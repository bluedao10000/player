import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Task } from "../src/contracts/discovery";
import { companionScenes, sceneForDraft } from "../src/contracts/companion-scenes";
import { actionRequest, draftBody, suggestionSchema, taskId } from "../src/server/editor/schema";
import { applySuggestion, blankDraft, draftDifferences, emptyScene } from "../components/site/EpisodeDraftEditor";

const task: Task = {
  id: "episode:123:456", version: 4, kind: "episode", status: "claimed", work: "tidal-post",
  title: "潮汐邮局", chapter: "episode-12", episode: 12, externalWorkId: "123", externalEpisodeId: "456",
  airedAt: "2026-01-02T00:00:00Z", sourceUrl: "https://bgm.tv/ep/456",
  assignee: "editor@example.com", updatedAt: "2026-01-03T00:00:00Z",
};

test("the editable template starts with the task identity and leaves prose open", () => {
  const draft = blankDraft(task, true);
  assert.equal(draft.episode, 12);
  assert.equal(draft.regions.cn, task.airedAt);
  assert.deepEqual(draft.reading, { introduction: "", paragraphs: [] });
  assert.equal(draft.scenes?.[0].id, "scene-1");
  assert.deepEqual(draft.scenes?.[0].evidence, [{ label: "", chapter: task.chapter, url: task.sourceUrl }]);
  assert.ok(draftBody.safeParse(draft).success);
  assert.equal(blankDraft(task, false).reading, undefined);
});

test("Pi proposals may change prose while preserving evidence and release scope", () => {
  const draft = blankDraft(task, true);
  const scene = draft.scenes![0];
  scene.character = "postman";
  scene.voice = { locale: "zh-CN", samples: [{ text: "请进。" }] };
  const enhanced = applySuggestion(draft, { introduction: "邮局来了客人。", opening: "请进。" }, task);
  assert.equal(enhanced.reading?.introduction, "邮局来了客人。");
  assert.equal(enhanced.scenes?.[0].opening, "请进。");
  assert.equal(enhanced.scenes?.[0].character, "postman");
  assert.deepEqual(enhanced.scenes?.[0].voice, scene.voice);
  assert.deepEqual(enhanced.scenes?.[0].evidence, scene.evidence);
  assert.deepEqual(enhanced.regions, draft.regions);
  assert.equal(suggestionSchema.safeParse({ opening: "请进。", episode: 42 }).success, false);
});

test("conflict comparison shows local and server text by field without modifying either draft", () => {
  const local = blankDraft(task, true);
  const scene = local.scenes![0];
  scene.label = "邮局柜台";
  scene.opening = "信还没送走。";
  scene.characterName = "邮差";
  local.reading = { introduction: "邮局来了客人。", paragraphs: ["本地第一段", "共有第二段"] };

  const server = structuredClone(local);
  server.reading!.paragraphs = ["服务器第一段", "共有第二段"];
  server.scenes![0].opening = "信已经在路上了。";
  const snapshot = structuredClone(local);
  assert.deepEqual(draftDifferences(local, server), [
    { section: "阅读引子", field: "阅读正文", local: "本地第一段\n\n共有第二段", latest: "服务器第一段\n\n共有第二段" },
    { section: "角色场景 · 邮局柜台", field: "角色开场白", local: "信还没送走。", latest: "信已经在路上了。" },
  ]);
  assert.deepEqual(local, snapshot);
  assert.deepEqual(draftDifferences(local, snapshot), []);
});

test("scene conflicts match stable IDs and distinguish added or removed scenes", () => {
  const local = blankDraft(task, false);
  local.scenes = [emptyScene(task.chapter!, "", "in-both"), emptyScene(task.chapter!, "", "local-only")];
  const server = blankDraft(task, false);
  server.scenes = [emptyScene(task.chapter!, "", "server-only"), emptyScene(task.chapter!, "", "in-both")];
  assert.deepEqual(draftDifferences(local, server).filter(({ field }) => field === "场景"), [
    { section: "角色场景 · local-only", field: "场景", local: "有此场景", latest: "" },
    { section: "角色场景 · server-only", field: "场景", local: "", latest: "有此场景" },
  ]);
});

test("only task identity and compare-and-swap revisions are accepted in a release request", () => {
  const request = { action: "publish", id: task.id, version: task.version, draftRevision: 2, releaseRevision: 0, confirmed: true };
  assert.ok(actionRequest.safeParse(request).success);
  for (const overrides of [
    { confirmed: false }, { work: "unrelated" }, { actor: "other@example.com" },
    { releasedAt: "2026-01-01T00:00:00Z" }, { version: -1 }, { draftRevision: 0 }, { releaseRevision: -1 },
  ]) {
    assert.equal(actionRequest.safeParse({ ...request, ...overrides }).success, false);
  }
  assert.equal(taskId.safeParse("../unrelated").success, false);
});

test("review confirmation requires a timezone-aware timestamp and an HTTPS evidence link", () => {
  const request = {
    action: "confirm", id: task.id, version: task.version, confirmed: true,
    airedAt: "2026-01-02T21:00:00+08:00", evidenceUrl: "https://bgm.tv/ep/456",
  };
  assert.ok(actionRequest.safeParse(request).success);
  const withUserInfo = new URL(request.evidenceUrl);
  withUserInfo.username = "editor";
  withUserInfo.password = crypto.randomUUID();
  for (const overrides of [
    { airedAt: "2026-01-02" }, { airedAt: "2026-01-02T12:00" }, { evidenceUrl: "//bgm.tv/ep/456" },
    { evidenceUrl: withUserInfo.href }, { evidenceUrl: "https:\\\\bgm.tv/ep/456" },
  ]) {
    assert.equal(actionRequest.safeParse({ ...request, ...overrides }).success, false);
  }
});

test("editor requests pin work scope to the owned task and sanitize content service failures", async (t) => {
  const { GET, POST } = await import("../app/api/discovery/route");
  const { databaseBridgeUrl } = await import("../src/server/db/bridge");
  const env: Record<string, string> = {
    OPS_DISCOVERY_MODE: "active", OPS_DB_BRIDGE: "1", KNOWLEDGE_OPS_URL: "https://knowledge.invalid",
    KNOWLEDGE_DISCOVERY_TOKEN: "fixture-discovery", KNOWLEDGE_EDITOR_TOKEN: "fixture-authoring",
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const url = "https://ops.invalid/api/discovery";
  const headers = { "content-type": "application/json", "x-folio-ops-email": task.assignee! };
  const operations: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const data = JSON.parse(String(init?.body));
    if (input === databaseBridgeUrl) {
      const operation = data.args[0];
      if (operation.operation === "board") return Response.json({ result: { mode: "active", tasks: [], warnings: [] } });
      assert.deepEqual(operation, { operation: "task", args: ["active", task.id] });
      return Response.json({ result: task });
    }
    assert.ok(input instanceof URL);
    const operation = input.pathname.split("/").at(-1)!;
    operations.push(operation);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-authoring");
    assert.equal(data.work, task.work);
    assert.equal(data.chapter, task.chapter);
    if (operation === "save") {
      assert.equal(new Headers(init?.headers).get("x-folio-ops-email"), task.assignee);
      assert.match(new Headers(init?.headers).get("idempotency-key") ?? "", /^ops-[a-f0-9]{64}$/);
      return Response.json({ draftRevision: 1, releaseRevision: 0, live: false, body: data.body });
    }
    return Response.json({ error: "private upstream credentials" }, { status: 422 });
  });

  const board = await GET(new Request(url + `?task=${task.id}`, { headers }));
  assert.equal(board.status, 200);
  const selected = await board.json();
  assert.equal(selected.selected.id, task.id);
  assert.equal(selected.selected.assignee, task.assignee);
  assert.equal(selected.actor, task.assignee);

  const draft = { action: "save", id: task.id, version: task.version, draftRevision: 0, body: blankDraft(task, true) };
  const submit = (value: unknown, email?: string) => POST(new Request(url, {
    method: "POST", headers: { ...headers, ...(email && { "x-folio-ops-email": email }) }, body: JSON.stringify(value),
  }));
  assert.equal((await submit(draft, "other@example.com")).status, 403);
  assert.equal((await submit({ ...draft, version: task.version - 1 })).status, 409);
  assert.equal((await submit({ ...draft, body: { ...draft.body, episode: 99 } })).status, 422);
  assert.deepEqual(operations, []);
  const saved = await submit(draft);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).state.draftRevision, 1);

  const failed = await submit({ action: "state", id: task.id, version: task.version });
  assert.equal(failed.status, 422);
  assert.ok(!(await failed.text()).includes("private upstream credentials"));
  assert.deepEqual(operations, ["save", "state"]);
});

test("companion scenes are additive, chapter-bound and valid editor drafts", () => {
  for (const source of companionScenes) {
    const chapter = "episode-" + source.episode;
    const body = { ...blankDraft(task, false), episode: source.episode };
    const scene = sceneForDraft(source.work, chapter, body)!;
    assert.equal(scene.character, source.character);
    assert.deepEqual(scene.evidence, [
      { label: "Bangumi 分集简介", chapter, url: "https://bgm.tv/ep/" + source.bangumiEpisode },
    ]);
    assert.equal("bangumiEpisode" in scene, false);
    assert.deepEqual(scene.knowledge?.map(item => item.kind), ["witnessed", "unknown"]);
    assert.ok(!JSON.stringify([scene.label, scene.opening, scene.prompt]).includes(source.unknown));
    assert.equal(sceneForDraft("other", chapter, body), undefined);
    assert.equal(sceneForDraft(source.work, "other", body), undefined);
    const draft = { ...body, scenes: [...body.scenes!, scene] };
    assert.ok(draftBody.safeParse(draft).success);
    assert.equal(sceneForDraft(source.work, chapter, draft), undefined);
    assert.equal(body.scenes!.length, 1);
  }
});
