import test from "node:test";
import assert from "node:assert/strict";
import {
  alignGroups,
  eligibleTask,
  episodeKey,
  matchEpisode,
  problem,
  proposal,
  toggleGroup,
} from "../src/contracts/batch";
import { demoEpisodes } from "../src/server/pi/fixtures";
import type { Task } from "../src/contracts/discovery";
import type { Pack } from "../src/contracts/ops-types";

test("AI groups cannot invent, duplicate or silently discard an episode", () => {
  const groups = alignGroups(
    ["a", "b", "c"],
    proposal.parse([
      { name: "冲突", reason: "人物选择", recommend: true, members: [1, 1, 30] },
      { name: "悬念", reason: "剧情线索", recommend: false, members: [1, 0] },
    ]),
  );
  assert.deepEqual(
    groups.map((g) => g.keys),
    [["b"], ["a"], ["c"]],
  );
  assert.equal(groups.at(-1)?.recommend, false);
  assert(!proposal.safeParse([{ name: "x", reason: "y", recommend: "yes", members: [-1] }]).success);
  assert.deepEqual(toggleGroup(toggleGroup(["keep"], groups[0].keys, true), ["b"], false), ["keep"]);
});

test("discovery jobs require a matching available regular episode", () => {
  const e = demoEpisodes[0];
  const t: Task = {
    id: "episode",
    version: 2,
    title: e.workTitle,
    status: "review",
    kind: "episode",
    work: e.workSlug,
    chapter: e.chapterSlug,
    episode: e.episode,
    updatedAt: "",
    hasCatalogueCopy: true,
  };
  assert(eligibleTask(t) && matchEpisode(t, e));
  assert.equal(episodeKey(e), t.work + "/" + t.chapter);
  assert(!matchEpisode(t, { ...e, episode: 1000 }));
  assert(!eligibleTask({ ...t, status: "withdrawn" }));
  assert(!eligibleTask({ ...t, nonRegular: true }));
  assert(!eligibleTask({ ...t, airedAt: "2099-01-01T00:00:00Z" }));
  assert(!eligibleTask({ ...t, hasCatalogueCopy: false }));
});

test("review isolates missing media, failed loads and invalid copy", () => {
  const p = {
    id: "p",
    link: { channel: "tieba" },
    title: "标题",
    hookPrompt: "问题",
    assets: [
      { slot: "slide_1_meme", packId: "p", channel: "tieba", mediaUrl: "cover" },
      { slot: "slide_2_chat", packId: "p", channel: "tieba", mediaUrl: "scene" },
      { slot: "social_copy", packId: "p", channel: "tieba", copyTitle: "标题", copyBody: "完整文案。" },
    ],
  } as Pack;
  assert.equal(problem(p, false), undefined);
  assert.equal(problem(p, true), "缺图");
  assert.equal(problem({ ...p, assets: p.assets.slice(1) }, false), "缺图");
  assert.equal(problem({ ...p, assets: p.assets.slice(0, 2) }, false), "明显错误");
  assert.equal(problem({ ...p, title: "{{title}}" }, false), "明显错误");
});

test("topic planning uses the selected Pi model with no write tools or internal ids", async (t) => {
  const { POST } = await import("../app/api/topic-plan/route");
  const previous = process.env;
  const base = "http://127.0.0.1:3425/v1";
  process.env = {
    ...previous,
    OPS_DEMO: "0",
    MAGPIE_BASE_URL: base,
    MAGPIE_API_KEY: "fixture",
    MAGPIE_CONTENT_MODEL: "codex/test",
    MAGPIE_IMAGE_MODEL: "codex/gpt-image-2",
  };
  t.after(() => {
    process.env = previous;
  });
  const models = { text: "codex/planner", image: "codex/gpt-image-2" };
  let reply = JSON.stringify([{ name: "人物冲突", reason: "意见分歧", recommend: true, members: [0] }]);
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url === base + "/models")
      return Response.json({ data: [{ id: models.text, modalities: { input: ["text"] } }] });
    assert.equal(req.url, base + "/responses");
    const body = await req.json();
    assert.equal(body.model, models.text);
    assert(!body.tools?.length);
    requests.push(JSON.stringify(body.input));
    const events = [
      { type: "response.created", response: { id: "resp_fixture", model: models.text } },
      { type: "response.output_item.added", item: { type: "message", id: "m", role: "assistant", content: [] } },
      { type: "response.content_part.added", part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", delta: reply },
      {
        type: "response.output_item.done",
        item: {
          type: "message",
          id: "m",
          role: "assistant",
          content: [{ type: "output_text", text: reply, annotations: [] }],
        },
      },
      { type: "response.completed", response: { status: "completed", model: models.text } },
    ];
    return new Response(events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    });
  });
  const run = () =>
    POST(
      new Request("http://localhost/api/topic-plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          models,
          topics: [
            { key: "private-key", title: "测试作品", episode: 1, hook: "两人意见分歧", recent: true, drafts: 0 },
          ],
        }),
      }),
    );
  const result = await run();
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).groups[0].keys, ["private-key"]);
  assert.match(requests[0], /测试作品/);
  assert.doesNotMatch(requests[0], /private-key/);
  reply = "invalid";
  assert.equal((await run()).status, 502);
});

test("pending discovery resolves only matching public material and leaves the source task unchanged", async (t) => {
  const { POST } = await import("../app/api/topic-sources/route");
  const { localDiscovery } = await import("../src/server/db/discovery");
  const old = process.env;
  process.env = { ...old, OPS_DB_BRIDGE: "0", OPS_DEMO: "1", OPS_DISCOVERY_MODE: "active" };
  t.after(() => {
    process.env = old;
  });
  const e = demoEpisodes[0];
  const task: Task = {
    id: "live",
    version: 3,
    kind: "episode",
    status: "pending",
    work: e.workSlug,
    chapter: e.chapterSlug,
    episode: e.episode,
    title: e.workTitle,
    hasCatalogueCopy: true,
    summary: "private note",
    updatedAt: "",
  };
  t.mock.method(localDiscovery, "task", async (_mode: string, id: string) => ({
    ...task,
    id,
    episode: id === "wrong" ? 999 : e.episode,
  }));
  const res = await POST(
    new Request("http://localhost/api/topic-sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([
        { id: "live", version: 3 },
        { id: "wrong", version: 3 },
        { id: "stale", version: 2 },
      ]),
    }),
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data[0].episode.hook, e.hook);
  assert.doesNotMatch(JSON.stringify(data), /private note/);
  assert(!data[1].episode && data[1].error);
  assert(!data[2].episode && data[2].error);
});
