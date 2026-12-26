import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { coverage, publicCatalog } from "../src/server/companion/coverage";
import type { CompanionManifestV1 } from "../src/server/companion/schema";

test("coverage only links verified recent aired scenes and resolves work-specific credits", async t => {
  const original = process.env.PLAYER_ORIGIN;
  process.env.PLAYER_ORIGIN = "https://reader.example.org";
  t.after(() => {
    if (original === undefined) delete process.env.PLAYER_ORIGIN;
    else process.env.PLAYER_ORIGIN = original;
  });
  const workId = "ranma-half-s3-2026";
  const packs = Object.fromEntries(["ryoga", "ranma", "absent"].map(characterId =>
    [workId + "/" + characterId, { characterId, workId, displayName: characterId }]));
  const manifest = { packs } as CompanionManifestV1;
  const alias = "cast-" + createHash("sha256").update("良牙").digest("hex").slice(0, 12);
  let mismatch = false;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.origin, process.env.PLAYER_ORIGIN);
    if (url.pathname === "/api/v1/knowledge/worlds/" + workId) return Response.json({
      work: { slug: workId }, chapters: [8, 9, 10, 11].map(episode => ({ episode, slug: "episode-" + episode })),
      characters: [{ slug: "ryoga", name: "响良牙" }, { slug: "ranma", name: "早乙女乱马" }],
    });
    assert.ok(url.searchParams.get("characters")?.split(",").includes(alias));
    assert.doesNotMatch(url.pathname, /episode-8/);
    if (url.pathname.includes("episode-9")) return new Response(null, { status: 404 });
    if (url.pathname.includes("episode-11")) return Response.json({ status: "scheduled", characters: ["ranma"] });
    return Response.json({ status: "aired", episode: mismatch ? 1 : 10, revision: 3, characters: [alias, "absent"] });
  });
  await assert.rejects(coverage(manifest, "other-work"), /请选择/);
  const result = await coverage(manifest, workId);
  assert.equal(result[0].href, process.env.PLAYER_ORIGIN + "/work/" + workId +
    "/chapter/episode-10?roleplay=1&latestRevision=3&roleCharacter=" + alias + "#episode-roleplay");
  assert.deepEqual(result.slice(1), [{ displayName: "ranma", inCast: true }, { displayName: "absent", inCast: false }]);
  mismatch = true;
  await assert.rejects(coverage(manifest, workId), /版本/);
});

test("read-only public coverage does not require local release pointers", async t => {
  const original = process.env.COMPANION_COVERAGE_MANIFEST_URL;
  t.after(() => {
    if (original === undefined) delete process.env.COMPANION_COVERAGE_MANIFEST_URL;
    else process.env.COMPANION_COVERAGE_MANIFEST_URL = original;
  });
  const endpoint = "https://media.example.org/published/v1/companions/manifest.json";
  const pack = { workId: "example", characterId: "one", displayName: "小雪", packUrl: "private" };
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(url.href, endpoint);
    assert.equal(options.redirect, "error");
    return Response.json({ schemaVersion: 1, enabled: true, packs: { "example/one": pack } });
  });
  delete process.env.COMPANION_COVERAGE_MANIFEST_URL;
  assert.equal(await publicCatalog(), undefined);
  process.env.COMPANION_COVERAGE_MANIFEST_URL = endpoint;
  assert.deepEqual((await publicCatalog())?.packs["example/one"], { workId: "example", characterId: "one", displayName: "小雪" });
  pack.characterId = "wrong";
  await assert.rejects(publicCatalog(), /格式异常/);
  process.env.COMPANION_COVERAGE_MANIFEST_URL = endpoint.replace("https:", "http:");
  await assert.rejects(publicCatalog(), /配置有误/);
});
