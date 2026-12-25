import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { startPostgres } from "../scripts/postgres";
import type { Pack } from "../src/contracts/ops-types";
import { handleDatabase } from "../src/server/db/binding";
import { databaseBridgeUrl, remoteStore } from "../src/server/db/bridge";
import { migrate, withDatabase } from "../src/server/db/postgres";
import { OpsError } from "../src/server/db/validation";

function rpc(method: string, args: unknown[], url = databaseBridgeUrl): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, args }),
  });
}

function status(expected: number) {
  return (error: unknown) => error instanceof OpsError && error.status === expected;
}

test("the database binding accepts only named operations at the internal origin", async () => {
  const connectionString = "";
  assert.equal((await handleDatabase(rpc("list", [], "https://folio.example/"), connectionString)).status, 404);
  assert.equal((await handleDatabase(rpc("list", [], `${databaseBridgeUrl}anywhere`), connectionString)).status, 404);
  assert.equal((await handleDatabase(new Request(databaseBridgeUrl), connectionString)).status, 404);
  assert.equal((await handleDatabase(rpc("query", ["SELECT 1"]), connectionString)).status, 400);
  assert.equal((await handleDatabase(rpc("constructor", []), connectionString)).status, 400);
  assert.equal((await handleDatabase(rpc("get", [{}]), connectionString)).status, 400);
  assert.equal((await handleDatabase(rpc("get", [randomUUID(), true]), connectionString)).status, 400);
  assert.equal((await handleDatabase(rpc("list", []), connectionString)).status, 503);
});

test("the bridge reports generic errors for broken internal transport", async (t) => {
  let failNetwork = true;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(input, databaseBridgeUrl);
    assert.equal(init?.redirect, "error");
    assert(init?.signal instanceof AbortSignal);
    if (failNetwork) throw new Error("internal connection details");
    return new Response("internal service details", { status: 502 });
  });
  const generic = { name: "OpsError", message: "数据库暂不可用", status: 503 };
  await assert.rejects(() => remoteStore.list(), generic);
  failNetwork = false;
  await assert.rejects(() => remoteStore.list(), generic);
});

test("the container store round-trips packs, metrics and leases through the binding on PostgreSQL", async (t) => {
  const pg = await startPostgres();
  t.after(pg.stop);
  await withDatabase(pg.url, migrate);
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    handleDatabase(new Request(input, init), pg.url));

  const sessionId = randomUUID();
  const firstLease = await remoteStore.acquireSession(sessionId, false);
  assert.equal(firstLease.entries, "");
  await assert.rejects(() => remoteStore.acquireSession(sessionId, true), status(409));

  const id = randomUUID();
  const channel = "community";
  const title = "一盏茶的秘密";
  const draft: Pack = {
    id, title,
    workSlug: "test-work", workTitle: "测试作品", chapterSlug: "episode-1", episode: 1,
    characterSlug: "tea-guest", characterName: "茶客", selectedProvider: "gemini", selectedModel: "test-model",
    piSessionId: sessionId, hookPrompt: "杯中是什么？", visualStyle: "diagonal_split",
    status: "DRAFT", version: 1, createdAt: new Date().toISOString(),
    assets: (["slide_1_meme", "slide_2_chat", "social_copy"] as const).map((slot) => {
      const assetId = randomUUID();
      return {
        id: assetId, packId: id, channel, slot,
        ...(slot === "social_copy" ? { copyTitle: title, copyBody: "茶凉之前，他终于开口了。" }
          : { mediaUrl: `/api/media/${assetId}` }),
      };
    }),
    link: {
      channel, utmCampaign: "bridge-test", utmContent: id, targetUrl: `https://example.test/?utm_content=${id}`,
      clicks: 0, guestTurn1Users: 0, guestTurn2Users: 0, registeredUsers: 0,
    },
  };
  const saved = await remoteStore.saveDraft(draft);
  assert.deepEqual(await remoteStore.get(id), saved);
  assert.deepEqual(await remoteStore.list({ channel }), [saved]);
  assert.equal(await remoteStore.get(randomUUID()), null);

  const [published] = await remoteStore.update([{
    packId: id, version: 1, status: "PUBLISHED", externalPostUrl: "https://example.test/post",
  }]);
  assert.equal(published.status, "PUBLISHED");
  assert.equal(published.version, 2);
  assert.equal(published.link.externalPostUrl, "https://example.test/post");
  await assert.rejects(() => remoteStore.update([{ packId: id, version: 1, status: "ARCHIVED" }]), status(409));

  const metrics = {
    utmContent: id, syncedAt: new Date().toISOString(),
    clicks: 8, guestTurn1Users: 4, guestTurn2Users: 2, registeredUsers: 1,
  };
  assert.equal(await remoteStore.metrics([metrics]), undefined);
  assert.equal(await remoteStore.metrics([{ ...metrics, clicks: 7, syncedAt: new Date(0).toISOString() }], true), undefined);
  assert.equal((await remoteStore.get(id))?.link.clicks, 8);

  const sessionEntries = '{"type":"session","version":3}\n';
  assert.equal(await remoteStore.finishSession(sessionId, firstLease.lease, sessionEntries), undefined);
  const resumed = await remoteStore.acquireSession(sessionId, true);
  assert.equal(resumed.entries, sessionEntries);
  await assert.rejects(() => remoteStore.finishSession(sessionId, firstLease.lease), status(409));
  assert.equal(await remoteStore.finishSession(sessionId, resumed.lease), undefined);
  assert.equal((await remoteStore.acquireSession(sessionId, true)).entries, sessionEntries);

  await assert.rejects(() => remoteStore.remove(id, 1), status(409));
  const removed = await remoteStore.remove(id, 2);
  assert.equal(removed.id, id);
  assert.equal(removed.objectIds.length, 2);
  assert.equal(await remoteStore.get(id), null);
  await assert.rejects(() => remoteStore.remove(id, 2), status(404));
});
