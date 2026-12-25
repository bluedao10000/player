import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { todayReleases } from "../src/server/db/releases";
import { getHooks, roleplayReply } from "../src/server/pi/knowledge";

const work = "tidepost", chapter = "episode-1";
const ref = { workSlug: work, chapterSlug: chapter };
const hooks = () => getHooks(ref, AbortSignal.timeout(2000));

function setup(t: TestContext, respond: (path: string) => Response) {
  const prior = process.env;
  const editor = randomUUID();
  process.env = {
    ...prior, OPS_DEMO: "0", CONTENT_API_URL: "https://reader.example", FOLIO_OPS_READ_MODE: "api",
    KNOWLEDGE_OPS_URL: "https://private.example", KNOWLEDGE_EDITOR_TOKEN: editor,
    KNOWLEDGE_DISCOVERY_TOKEN: randomUUID(), CONTENT_ROLEPLAY_TOKEN: randomUUID(),
    KNOWLEDGE_OPS_CF_CLIENT_ID: "", KNOWLEDGE_OPS_CF_CLIENT_SECRET: "", CONTENT_RELEASE_DATABASE_URL: "",
  };
  t.after(() => { process.env = prior; });
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const req = new Request(url, init);
    requests.push(req);
    if (req.url === "https://reader.example/api/v1/knowledge/worlds/tidepost/chapters/episode-1") {
      return Response.json({
        work: { title: "潮汐邮局" }, chapter: { slug: chapter, episode: 1, intro: "来信" },
        scenes: [{ slug: "old-public-scene" }],
      });
    }
    return respond(new URL(req.url).pathname);
  });
  return { editor, requests };
}

test("unified reads keep the editor credential on the private origin and only send episode identifiers", async t => {
  const { requests, editor } = setup(t, path => path.endsWith("/today-releases")
    ? Response.json([ref])
    : Response.json({ work, chapter, episode: 1, scenes: [
      { id: "letter", character: "postman", characterName: "邮差", prompt: "谁寄的？", knowledge: [{ text: "private" }] },
    ] }));
  assert.deepEqual(await todayReleases(), [ref]);
  const result = await hooks();
  assert.equal(result.characterName, "邮差");
  assert(!JSON.stringify(result).includes("private"));
  assert.equal(requests.length, 3);
  const [timeline, page, scene] = requests;
  assert.equal(page.method, "GET");
  assert(!page.headers.has("authorization"));
  for (const [req, operation, body] of [
    [timeline, "today-releases", {}], [scene, "released-roleplay", { work, chapter }],
  ] as const) {
    assert.equal(req.url, "https://private.example/internal/ops/" + operation);
    assert.equal(req.headers.get("authorization"), "Bearer " + editor);
    assert(!req.headers.has("X-Folio-Ops-Email") && !req.headers.has("Idempotency-Key"));
    assert.equal(req.method, "POST");
    assert.equal(req.redirect, "error");
    assert.deepEqual(await req.json(), body);
  }
});

test("private read errors, missing material and malformed responses cannot retry the legacy source", async t => {
  let response = () => new Response(null, { status: 503 });
  const { requests } = setup(t, () => response());
  await assert.rejects(todayReleases(), { status: 503 });
  await assert.rejects(hooks(), /角色资料暂不可用/);
  response = () => new Response(null, { status: 404 });
  await assert.rejects(hooks(), /缺少可用/);
  response = () => Response.json([{ ...ref, unpublished: true }]);
  await assert.rejects(todayReleases());
  response = () => Response.json({ work, chapter: "wrong" });
  await assert.rejects(hooks(), /角色资料暂不可用/);
  assert(requests.every(req => !req.url.includes("/episodes/") && !req.url.includes("/scenes/")));
  delete process.env.KNOWLEDGE_EDITOR_TOKEN;
  await assert.rejects(todayReleases(), { status: 503 });
  await assert.rejects(hooks(), /角色资料暂不可用/);
  process.env.FOLIO_OPS_READ_MODE = "invalid";
  await assert.rejects(todayReleases(), /FOLIO_OPS_READ_MODE/);
  await assert.rejects(hooks(), /FOLIO_OPS_READ_MODE/);
  delete process.env.FOLIO_OPS_READ_MODE;
  assert.equal(await todayReleases(), undefined);
});

test("API rehearsal needs its own credential and never falls back to the content CLI", async t => {
  const { requests } = setup(t, path => path.endsWith("/released-roleplay")
    ? Response.json({ work, chapter, episode: 1, scenes: [
      { id: "letter", character: "postman", characterName: "邮差", prompt: "谁寄的？" },
    ] })
    : new Response(null, { status: 503 }));
  const episode = await hooks();
  const preview = () => roleplayReply(episode, "谁寄的？", AbortSignal.timeout(2000));
  process.env.KNOWLEDGE_CONTENT_BIN = "unused-legacy-binary";
  delete process.env.FOLIO_PREVIEW_URL;
  delete process.env.FOLIO_PREVIEW_TOKEN;
  await assert.rejects(preview(), /FOLIO_PREVIEW_URL/);
  process.env.FOLIO_PREVIEW_URL = "https://private.example/api/internal/ops/roleplay-preview";
  await assert.rejects(preview(), /FOLIO_PREVIEW_TOKEN/);
  assert.equal(requests.length, 2);
  process.env.FOLIO_PREVIEW_TOKEN = randomUUID();
  await assert.rejects(preview(), /试演未完成/);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].headers.get("authorization"), "Bearer " + process.env.FOLIO_PREVIEW_TOKEN);
});
