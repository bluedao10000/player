import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { Artifact, ChatRequest, OpsEvent, Pack, PackChange } from "../src/contracts/ops-types";
import { isolateDemo } from "../scripts/demo-env";
import { startPostgres } from "../scripts/postgres";
import { copyBody, copyTitle, toolInputs } from "../src/server/pi/validation";

test("the Pi SDK persists conversations and prepares editable two-image drafts for gallery review", { timeout: 90_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folio-ops-chat-"));
  let pg: Awaited<ReturnType<typeof startPostgres>> | undefined;
  let db: typeof import("../src/server/db") | undefined;
  try {
    pg = await startPostgres(join(root, "postgres"));
    isolateDemo(root, pg.url);
    db = await import("../src/server/db");
    await db.migrate();
    const { store, objects } = db;
    const { runChat, getBrief } = await import("../src/server/pi");
    const pool = db.pool;
    const { POST: changePacks } = await import("../app/api/packs/route");

    const finishes = new Map<string, number>();
    const finishSession = store.finishSession;
    t.mock.method(store, "finishSession", async (...args: Parameters<typeof finishSession>) => {
      await finishSession(...args);
      finishes.set(args[0], (finishes.get(args[0]) ?? 0) + 1);
    });

    // Inspect the real session at prompt time, independent of the demo model's chosen calls.
    const { AgentSession } = await import("@earendil-works/pi-coding-agent");
    const prompt = AgentSession.prototype.prompt;
    let activeTools: Set<string>;
    let modelContext: Record<string, unknown> = {};
    const turnDirectories = new Set<string>();
    const gateStarted = Promise.withResolvers<void>();
    const gateRelease = Promise.withResolvers<void>();
    t.mock.method(AgentSession.prototype, "prompt", async function (this: InstanceType<typeof AgentSession>, ...args: Parameters<typeof prompt>) {
      activeTools = new Set(this.getActiveToolNames());
      turnDirectories.add(this.sessionManager.getCwd());
      const serialized = String(args[0]).match(/工作上下文：\n(.+)\n\n编辑指令：/u)?.[1];
      modelContext = serialized ? JSON.parse(serialized) as Record<string, unknown> : {};
      if (String(args[0]).includes("等待租约测试")) {
        gateStarted.resolve();
        await gateRelease.promise;
      }
      return prompt.apply(this, args);
    });

    async function chat(input: ChatRequest, expectedError?: RegExp) {
      activeTools = new Set();
      const events: OpsEvent[] = [];
      let initialFinishes = 0;
      let finishesAtDone = 0;
      await runChat(input, (event) => {
        events.push(event);
        if (event.type === "session") initialFinishes = finishes.get(event.sessionId) ?? 0;
        if (event.type === "done" && events[0]?.type === "session") {
          finishesAtDone = finishes.get(events[0].sessionId) ?? 0;
        }
      }, AbortSignal.timeout(22_000));
      const [session] = events;
      assert(session?.type === "session");
      assert.equal(session.provider, input.provider);
      assert.equal(session.demo, true);
      if (input.sessionId) assert.equal(session.sessionId, input.sessionId);
      assert.equal(events.at(-1)?.type, "done");
      assert.equal(events.filter((event) => event.type === "done").length, 1);
      const errors = events.filter((event) => event.type === "error");
      if (expectedError) {
        assert.equal(errors.length, 1);
        assert.match(errors[0].message, expectedError);
      } else {
        assert.deepEqual(errors, []);
        assert.equal(finishesAtDone, initialFinishes + 1, "SSE ends after the database session commits");
        assert(events.some((event) => event.type === "text_delta" && event.delta.length > 0));
      }
      const artifacts = events.flatMap((event) => event.type === "artifact" ? [event.artifact] : []);
      return { sessionId: session.sessionId, events, artifacts, activeTools };
    }

    function artifact<K extends Artifact["kind"]>(artifacts: Artifact[], kind: K): Extract<Artifact, { kind: K }> {
      const match = artifacts.findLast((item): item is Extract<Artifact, { kind: K }> => item.kind === kind);
      assert(match, `expected ${kind} artifact`);
      return match;
    }

    function image(pack: Pack, slot: "slide_1_meme" | "slide_2_chat") {
      const asset = pack.assets.find((asset) => asset.slot === slot);
      assert(asset?.mediaUrl);
      return asset;
    }

    async function confirm(changes: PackChange[]) {
      const response = await changePacks(new Request("http://localhost/api/packs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changes }),
      }));
      assert.equal(response.status, 200);
      const { packs } = await response.json() as { packs: Pack[] };
      return packs;
    }

    const initial = await getBrief();
    assert.equal(initial.demo, true);
    assert(initial.episodes.length >= 1);
    assert.equal(initial.packs.length, 0);

    const ordinary = await chat({ provider: "gemini", mode: "studio", episode: initial.episodes[0], regenerate: false,
      message: "你觉得‘画一张夜宴海报’这个描述清楚吗？" });
    const packTools = ["folio_get_episode_hooks", "generate_creative_meme", "render_slide2_chat"] as const;
    const studioTools = new Set([...packTools, "edit_creative_meme", "manage_packs"]);
    assert.deepEqual(ordinary.activeTools, studioTools);
    assert.deepEqual(ordinary.artifacts, []);
    assert.equal((await store.list()).length, 0);

    const turn = await chat({
      provider: "gemini", mode: "studio", visualStyle: "micro_expression", message: "/pack 做一套西都夜宴的小红书双图包",
    });
    assert.deepEqual(turn.activeTools, new Set(packTools));
    const { sessionId } = turn;
    const finished = turn.events.flatMap((event) => event.type === "tool" && event.phase === "end" ? [event.tool] : []);
    for (const tool of packTools) {
      assert(finished.includes(tool), `expected completion of ${tool}`);
    }

    const { pack } = artifact(turn.artifacts, "pack");
    assert.equal(pack.status, "DRAFT");
    assert.equal(pack.piSessionId, sessionId);
    assert.equal(pack.selectedProvider, "gemini");
    assert.equal(pack.visualStyle, "micro_expression");
    assert.match(pack.selectedModel, /\+ gemini-nano-banana-3$/u);
    assert.equal(pack.assets.length, 3);
    assert.equal(turn.artifacts.filter(item => item.kind === "pack_action").length, 0);
    const copy = pack.assets.find((asset) => asset.slot === "social_copy");
    assert(copy?.copyBody && copy.copyTitle);
    assert(copyTitle.safeParse(copy.copyTitle).success);
    assert(copyBody.safeParse(copy.copyBody).success);

    for (const slot of ["slide_1_meme", "slide_2_chat"] as const) {
      const asset = image(pack, slot);
      const png = Buffer.from(await objects.get(asset.mediaUrl!.split("/").at(-1)!));
      assert.equal(png.toString("ascii", 12, 16), "IHDR");
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1440]);
    }

    const link = new URL(pack.link.targetUrl);
    assert.equal(link.pathname, `/work/${pack.workSlug}`);
    assert.equal(link.searchParams.get("prompt"), pack.hookPrompt);
    assert.equal(link.searchParams.get("chapter"), pack.chapterSlug);
    assert.equal(link.searchParams.get("roleScene"), "west-capital-banquet-maomao");
    assert.equal(link.searchParams.get("roleCharacter"), pack.characterSlug);
    assert.equal(link.searchParams.get("utm_source"), pack.link.channel);
    assert.equal(link.searchParams.get("utm_content"), pack.id);
    assert.equal(link.searchParams.get("explore"), "1");

    assert.equal((await store.get(pack.id))?.status, "DRAFT");
    assert.equal((await confirm([{ packId: pack.id, version: pack.version, status: "APPROVED" }]))[0].status, "APPROVED");

    const restarted = await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { runChat } from "./src/server/pi/index.ts";
      import { pool } from "./src/server/db/index.ts";
      const events = [];
      try {
        await runChat(JSON.parse(process.argv[1]), event => events.push(event), AbortSignal.timeout(10_000));
        process.stdout.write(JSON.stringify(events));
      } finally {
        await pool.end();
      }
    `, JSON.stringify({ sessionId, provider: "gemini", mode: "studio", message: "重启后继续聊构图" })]);
    const restartedEvents = JSON.parse(restarted.stdout) as OpsEvent[];
    assert(!restartedEvents.some(event => event.type === "error"));
    assert.equal(restartedEvents.at(-1)?.type, "done");
    const { rows: [dbTranscript] } = await pool.query<{ entries_jsonl: string; locked_until: Date | null }>(
      "SELECT entries_jsonl, locked_until FROM growth.pi_sessions WHERE session_id=$1", [sessionId],
    );
    const lines = dbTranscript.entries_jsonl.trim().split("\n");
    assert.deepEqual(JSON.parse(lines[0]).id, sessionId);
    assert(dbTranscript.entries_jsonl.includes("做一套西都夜宴的小红书双图包"));
    assert(dbTranscript.entries_jsonl.includes("重启后继续聊构图"));
    assert.equal(dbTranscript.locked_until, null);

    const inFlight = chat({ sessionId, provider: "gemini", mode: "studio", message: "等待租约测试" });
    try {
      await Promise.race([gateStarted.promise, inFlight.then(() => assert.fail("first request never started its turn"))]);
      const busy = await chat({ sessionId, provider: "openai", mode: "studio", message: "同时发出第二轮" },
        /会话正在处理上一轮请求/);
      assert.deepEqual(busy.artifacts, []);
    } finally {
      gateRelease.resolve();
      await inFlight;
    }

    const revised = await chat({
      sessionId, provider: "openai", mode: "studio", packId: pack.id, message: "/edit 把画面调成冷蓝色",
    });
    assert.deepEqual(revised.activeTools, new Set(["edit_creative_meme"]));
    const edit = artifact(revised.artifacts, "pack").pack;
    assert.equal(edit.status, "DRAFT");
    assert.equal(edit.selectedProvider, "openai");
    assert.equal(edit.visualStyle, "micro_expression");
    assert.notEqual(edit.id, pack.id);
    assert.equal(edit.link.utmContent, edit.id);
    assert.notEqual(image(edit, "slide_1_meme").mediaUrl, image(pack, "slide_1_meme").mediaUrl);
    assert.notDeepEqual(await objects.get(image(edit, "slide_1_meme").mediaUrl!.split("/").at(-1)!),
      await objects.get(image(pack, "slide_1_meme").mediaUrl!.split("/").at(-1)!));
    assert.equal(image(edit, "slide_2_chat").mediaUrl, image(pack, "slide_2_chat").mediaUrl);
    assert.equal(edit.assets.find((asset) => asset.slot === "social_copy")?.copyBody, copy.copyBody);
    assert.equal((await store.get(pack.id))?.status, "APPROVED");

    const polished = await chat({
      sessionId, provider: "openai", mode: "studio", packId: edit.id, selection: copy.copyBody,
      message: "/edit 让这句更有悬念",
    });
    assert.deepEqual(polished.activeTools, new Set());
    const polish = artifact(polished.artifacts, "pack").pack;
    assert.notEqual(polish.id, edit.id);
    assert.equal(polish.link.utmContent, polish.id);
    assert.notEqual(polish.assets.find((asset) => asset.slot === "social_copy")?.copyBody, copy.copyBody);
    assert.equal((await store.get(edit.id))?.assets.find((asset) => asset.slot === "social_copy")?.copyBody, copy.copyBody);
    assert.equal(image(polish, "slide_1_meme").mediaUrl, image(edit, "slide_1_meme").mediaUrl);
    assert.equal(image(polish, "slide_2_chat").mediaUrl, image(edit, "slide_2_chat").mediaUrl);
    assert(copyBody.safeParse(polish.assets.find(asset => asset.slot === "social_copy")?.copyBody).success);
    const rejectedPolish = await chat({
      sessionId, provider: "openai", mode: "studio", packId: edit.id, selection: "越是",
      message: "/edit 让这个字更有悬念",
    }, /标题须为一行且最多 20 字/u);
    assert.deepEqual(rejectedPolish.artifacts, []);

    const natural = await chat({
      sessionId, provider: "gemini", mode: "studio", channel: "community", visualStyle: "clue_board", message: "画一张夜宴海报",
    });
    assert.deepEqual(natural.activeTools, studioTools);
    const naturalPack = artifact(natural.artifacts, "pack").pack;
    assert.equal(naturalPack.workSlug, pack.workSlug);
    assert.equal(naturalPack.link.channel, "community");
    assert.equal(naturalPack.visualStyle, "clue_board");
    assert.match(image(naturalPack, "slide_1_meme").promptUsed ?? "", /线索海报/u);
    for (const tool of ["folio_get_episode_hooks", "generate_creative_meme", "render_slide2_chat"] as const) {
      assert(natural.events.some((event) => event.type === "tool" && event.phase === "end" && event.tool === tool));
    }

    const naturalEdit = await chat({ sessionId, provider: "openai", mode: "studio", packId: naturalPack.id,
      channel: "tieba", message: "把标题字改大一点" });
    assert.deepEqual(naturalEdit.activeTools, studioTools);
    const naturalRevision = artifact(naturalEdit.artifacts, "pack").pack;
    assert(naturalEdit.events.some((event) => event.type === "tool" && event.phase === "end" && event.tool === "edit_creative_meme"));
    assert.equal(naturalRevision.selectedProvider, "openai");
    assert.equal(naturalRevision.visualStyle, "clue_board");
    assert.equal(naturalRevision.link.channel, naturalPack.link.channel);
    assert.notEqual(image(naturalRevision, "slide_1_meme").mediaUrl, image(naturalPack, "slide_1_meme").mediaUrl);
    assert.equal(image(naturalRevision, "slide_2_chat").mediaUrl, image(naturalPack, "slide_2_chat").mediaUrl);

    const customId = randomUUID();
    const customHook = "猫猫，外使提起虫灾时，你看见谁先放下筷子？";
    const customLink = new URL(naturalPack.link.targetUrl);
    customLink.searchParams.set("utm_content", customId);
    customLink.searchParams.set("prompt", customHook);
    const custom = await store.saveDraft({
      ...naturalPack, id: customId, hookPrompt: customHook,
      link: { ...naturalPack.link, utmContent: customId, targetUrl: customLink.href },
      assets: naturalPack.assets.map((asset) => ({ ...asset, id: randomUUID(), packId: customId })),
    });
    const regeneration = { sessionId, provider: "openai", mode: "studio", message: "/pack 重新生成",
      packId: custom.id, visualStyle: "contrast_comic", regenerate: true } as const satisfies ChatRequest;
    for (const invalid of [
      { ...regeneration, message: "重新生成" }, { ...regeneration, channel: "tieba" } as const,
      { ...regeneration, packId: undefined }, { ...regeneration, episode: initial.episodes[0] },
    ]) {
      const rejected = await chat(invalid, /重新生成只能使用源图文包及其原渠道/);
      assert.deepEqual(rejected.artifacts, []);
    }
    const regenerated = artifact((await chat(regeneration)).artifacts, "pack").pack;
    assert.equal(regenerated.selectedProvider, "openai");
    assert.equal(regenerated.visualStyle, "contrast_comic");
    assert.equal(regenerated.status, "DRAFT");
    assert.notEqual(regenerated.id, custom.id);
    assert.equal(regenerated.workSlug, custom.workSlug);
    assert.equal(regenerated.chapterSlug, custom.chapterSlug);
    assert.equal(regenerated.characterSlug, custom.characterSlug);
    assert.equal(regenerated.link.channel, custom.link.channel);
    assert.equal(regenerated.hookPrompt, customHook);
    assert.equal(new URL(regenerated.link.targetUrl).searchParams.get("prompt"), customHook);
    for (const slot of ["slide_1_meme", "slide_2_chat"] as const) {
      assert.notEqual(image(regenerated, slot).mediaUrl, image(custom, slot).mediaUrl);
    }
    assert.deepEqual(await store.get(custom.id), custom);

    const otherWork = artifact((await chat({
      sessionId, provider: "gemini", mode: "studio", message: "/pack 做一套星际牛仔的海报",
    })).artifacts, "pack").pack;
    assert.notEqual(otherWork.workSlug, pack.workSlug);

    const sourceCover = image(pack, "slide_1_meme");
    const recentCover = image(naturalRevision, "slide_1_meme");
    const newCover = image(regenerated, "slide_1_meme");
    const getImage = objects.get;
    const reads: string[] = [];
    const getReference = t.mock.method(objects, "get", async (id: string) => {
      reads.push(id);
      return getImage(id);
    });
    const objectId = (asset: ReturnType<typeof image>) => asset.mediaUrl!.split("/").at(-1)!;
    try {
      const otherEpisode = initial.episodes.find(item => item.workSlug === otherWork.workSlug);
      assert(otherEpisode);
      await chat({
        sessionId, provider: "gemini", mode: "studio", packId: pack.id, episode: otherEpisode,
        message: `/pack 做一套星际牛仔的海报，参考 ${sourceCover.id}`,
      }, /参考图须从本轮可选封面中选择/u);
      assert.deepEqual(reads, []);
      const withReferences = await chat({
        sessionId, provider: "gemini", mode: "studio", packId: pack.id,
        message: `/pack 做一套西都夜宴的海报，参考 ${sourceCover.id} ${recentCover.id}`,
      });
      assert.deepEqual(reads.splice(0), [objectId(sourceCover), objectId(recentCover)]);
      const { rows: [withReferenceTranscript] } = await pool.query<{ entries_jsonl: string }>(
        "SELECT entries_jsonl FROM growth.pi_sessions WHERE session_id=$1", [sessionId],
      );
      assert.match(withReferenceTranscript.entries_jsonl, /coverReferences/u);
      assert.equal(artifact(withReferences.artifacts, "pack").pack.workSlug, pack.workSlug);

      await chat({
        sessionId, provider: "openai", mode: "studio", packId: naturalRevision.id,
        message: `/edit 加强暖金宫灯逆光，参考 ${newCover.id} ${sourceCover.id}`,
      });
      assert.deepEqual(reads.splice(0), [objectId(recentCover), objectId(newCover), objectId(sourceCover)]);
      const choices = modelContext.coverReferences as { assetId: string }[];
      assert(choices.length <= 6);
      assert(choices.some(choice => choice.assetId === newCover.id));
      assert(!choices.some(choice => choice.assetId === image(otherWork, "slide_1_meme").id));

      await chat({
        sessionId, provider: "openai", mode: "studio", packId: naturalRevision.id,
        message: `/edit 调灯光，参考 ${newCover.id} ${image(otherWork, "slide_1_meme").id}`,
      }, /参考图须从本轮可选封面中选择/u);
      assert.deepEqual(reads, []);
      await chat({ ...regeneration, message: `/pack 参考 ${sourceCover.id} 重新生成` }, /重新生成需要重新创作封面/u);
      assert.deepEqual(reads, []);
    } finally {
      getReference.mock.restore();
    }

    for (const command of ["/assets", "/gallery"]) {
      const gallery = await chat({ sessionId, provider: "openai", mode: "gallery", message: `${command} 线索海报` });
      assert.deepEqual(gallery.activeTools, new Set(["manage_packs"]));
      const records = artifact(gallery.artifacts, "records");
      assert(records.packs.some(result => result.id === naturalPack.id));
      assert(records.packs.every(result => result.visualStyle === "clue_board"));
    }
    const archive = await chat({ sessionId, provider: "openai", mode: "gallery", packId: regenerated.id,
      message: "/gallery 归档这套" });
    const archivePreview = artifact(archive.artifacts, "pack_action");
    assert.deepEqual(archivePreview.changes, [{ packId: regenerated.id, version: regenerated.version, status: "ARCHIVED" }]);
    assert.equal((await store.get(regenerated.id))?.status, "DRAFT");
    assert.equal((await confirm(archivePreview.changes))[0].status, "ARCHIVED");

    const naturalPublish = await chat({ sessionId, provider: "openai", mode: "studio", packId: pack.id,
      message: "登记已发布 https://example.test/post/night-banquet" });
    assert.deepEqual(naturalPublish.activeTools, studioTools);
    const publishChanges = artifact(naturalPublish.artifacts, "pack_action").changes;
    assert.deepEqual(publishChanges, [{
      packId: pack.id, version: pack.version + 1, status: "PUBLISHED", externalPostUrl: "https://example.test/post/night-banquet",
    }]);

    const published = await chat({
      sessionId, provider: "openai", mode: "gallery", packId: pack.id, message: "/publish https://example.test/post/night-banquet",
    });
    assert.equal((await store.get(pack.id))?.status, "APPROVED");
    assert.equal((await confirm(artifact(published.artifacts, "pack_action").changes))[0].status, "PUBLISHED");

    await store.metrics([{
      utmContent: pack.id, syncedAt: new Date().toISOString(),
      clicks: 80, guestTurn1Users: 36, guestTurn2Users: 20, registeredUsers: 5,
    }]);
    const funnel = await chat({ sessionId, provider: "openai", mode: "insights", message: "/funnel", packId: pack.id });
    assert.deepEqual(funnel.activeTools, new Set(["manage_packs"]));
    const insights = artifact(funnel.artifacts, "insights");
    assert.equal(insights.packs.find((result) => result.id === pack.id)?.link.guestTurn1Users, 36);
    assert(insights.recommendation.length > 0);
    assert((await getBrief()).packs.some((result) => result.id === pack.id && result.status === "PUBLISHED"));
    const emptySession = randomUUID();
    const initialLease = await store.acquireSession(emptySession, false);
    await store.finishSession(emptySession, initialLease.lease);
    await chat({ sessionId: emptySession, provider: "gemini", mode: "studio", packId: pack.id, message: "继续聊这张海报" });

    assert(turnDirectories.size > 1);
    for (const directory of turnDirectories) await assert.rejects(access(directory), { code: "ENOENT" });
  } finally {
    try {
      await db?.pool.end();
    } finally {
      try {
        await pg?.stop();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});

test("supporting copy limits count characters and sentences independently of the trial link", () => {
  assert(copyTitle.safeParse("字".repeat(20)).success);
  assert(!copyTitle.safeParse("字".repeat(21)).success);
  assert(!copyTitle.safeParse("一行\n两行").success);
  assert(copyBody.safeParse(`${"字".repeat(44)}。${"字".repeat(44)}？`).success);
  assert(!copyBody.safeParse(`${"字".repeat(45)}。${"字".repeat(44)}？`).success);
  const tags = "#追番 #悬疑 #推理 #角色 #动漫";
  const prose = "风".repeat(81) + "。起风了。谁来了？";
  assert.equal([...prose].length, 90);
  assert.equal(copyBody.parse(prose + tags), prose + tags);
  assert(!copyBody.safeParse(prose + "啊" + tags).success);
  assert(!copyBody.safeParse(prose + tags + " #超限").success);
  assert(!copyBody.safeParse(prose + "#https://example.org").success);
  for (const value of ["这眼神我懂", "一句。" + tags, "真的？！再看一眼", "一…二～三~", "一。二！三？四。", "第1集 #追番"]) {
    assert.equal(copyBody.parse(value), value);
  }
  for (const value of [tags, "……！？", "一句。两句。三句。四句。五句。", "一…二～三~四. 五",
    "正文\n换行", "末尾换行\n", "正文?explore=1", "字".repeat(91), "正文 #" + "字".repeat(21)]) {
    assert(!copyBody.safeParse(value).success, value);
  }
  assert(!copyBody.safeParse("有人开口了。去 https://www.folio.example/ 试聊。").success);
});

test("image tools accept only asset UUID references within each image count", () => {
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const generation = { prompt: "“这顿饭不对劲”", aspectRatio: "3:4" };
  const edit = { assetId: randomUUID(), editInstruction: "暖金宫灯逆光" };
  assert(toolInputs.generate_creative_meme.safeParse({ ...generation, referenceImages: ids.slice(0, 4) }).success);
  assert(!toolInputs.generate_creative_meme.safeParse({ ...generation, referenceImages: ids }).success);
  assert(toolInputs.edit_creative_meme.safeParse({ ...edit, referenceImages: ids.slice(0, 3) }).success);
  assert(!toolInputs.edit_creative_meme.safeParse({ ...edit, referenceImages: ids.slice(0, 4) }).success);
  assert(!toolInputs.edit_creative_meme.safeParse({ ...edit, referenceImages: [`https://example.test/${ids[0]}`] }).success);
});

test("the optional follow-up stays separate from the actual roleplay question", () => {
  const input = { workSlug: "drama", chapterSlug: "episode-9", characterSlug: "lead",
    hookPrompt: "你为什么买下它？", title: "这包药从哪来", copyBody: "他连用法都不知道。谁告诉他这是药？" };
  const schema = toolInputs.render_slide2_chat;
  assert.equal(schema.parse(input).followUp, undefined);
  const followUp = "你会先问谁？";
  assert.deepEqual(schema.parse({ ...input, followUp }), { ...input, followUp });
  for (const value of ["问".repeat(41), "https://example.org", "问题\n答案"]) {
    assert(!schema.safeParse({ ...input, followUp: value }).success);
  }
});
