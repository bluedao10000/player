import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import type { MetricsUpdate, Pack, PackChange } from "../src/contracts/ops-types";
import { isolateDemo } from "../scripts/demo-env";
import { startPostgres } from "../scripts/postgres";

type DatabaseModule = typeof import("../src/server/db");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS2QAAAAASUVORK5CYII=", "base64");
const session = randomUUID();
let root: string;
let pg: Awaited<ReturnType<typeof startPostgres>>;
let db: DatabaseModule;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "folio-ops-store-"));
  pg = await startPostgres(join(root, "postgres"));
  isolateDemo(root, pg.url);
  db = await import("../src/server/db");
  await Promise.all([db.migrate(), db.migrate()]);
});

beforeEach(async () => {
  await db.pool.query("TRUNCATE batch.jobs,batch.returns,growth.pi_sessions, growth.assets, growth.pack_links, growth.packs");
});

after(async () => {
  try {
    await db?.pool.end();
  } finally {
    try {
      await pg?.stop();
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  }
});

function request(path: string, body: object, token?: string) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function localServer(
  context: TestContext, handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
): Promise<string> {
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => response.writeHead(500).end());
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

function setEnv(context: TestContext, key: string, value: string): void {
  const previous = process.env[key];
  process.env[key] = value;
  context.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

async function draft(workSlug: string, title = "西都夜宴"): Promise<Pack> {
  const id = randomUUID();
  const channel = "xiaohongshu";
  const workTitle = "演示作品";
  const assets: Pack["assets"] = await Promise.all((["slide_1_meme", "slide_2_chat"] as const).map(async (slot) => {
    const assetId = randomUUID();
    return { id: assetId, packId: id, channel, slot, mediaUrl: await db.objects.put(assetId, png) };
  }));
  assets.push({ id: randomUUID(), packId: id, channel, slot: "social_copy", copyTitle: title, copyBody: "第一杯酒过后，谁先放下了筷子？" });
  return {
    id, title, workSlug, workTitle, chapterSlug: "episode-11", episode: 11,
    characterSlug: "maomao", characterName: "猫猫", selectedProvider: "gemini", selectedModel: "demo",
    piSessionId: session, hookPrompt: "谁先放下了筷子？", status: "DRAFT", version: 1,
    createdAt: new Date(0).toISOString(), assets, visualStyle: "clue_board",
    link: {
      channel, utmCampaign: "night-banquet", utmContent: id, targetUrl: `https://example.test/work/${workSlug}?utm_content=${id}`,
      clicks: 0, guestTurn1Users: 0, guestTurn2Users: 0, registeredUsers: 0,
    },
  };
}

async function save(workSlug: string, title?: string): Promise<Pack> {
  return db.store.saveDraft(await draft(workSlug, title));
}

function hasStatus(status: number) {
  return (error: unknown) => typeof error === "object" && error !== null && "status" in error && error.status === status;
}

test("replays the six-table migration in real PG17 and serves private UUID PNGs", async () => {
  const result = await db.pool.query<{ server_version_num: string }>("SHOW server_version_num");
  assert.equal(result.rows[0].server_version_num.slice(0, 2), "17");
  const tables = await db.pool.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'growth' ORDER BY tablename",
  );
  assert.deepEqual(tables.rows.map(({ tablename }) => tablename), ["assets", "pack_links", "packs", "pi_sessions", "poster_bases", "visual_references"]);

  const pack = await save("png-work");
  const [first, second, copy] = pack.assets;
  const keys = await db.pool.query<{ r2_key: string | null }>(
    "SELECT r2_key FROM growth.assets WHERE pack_id = $1 ORDER BY slot", [pack.id],
  );
  assert.deepEqual(keys.rows.map(({ r2_key }) => r2_key), [`media/${first.id}.png`, `media/${second.id}.png`, null]);
  assert.equal(copy.copyTitle, pack.title);
  assert.equal(await db.objects.put(first.id, png), first.mediaUrl);
  await assert.rejects(() => db.objects.put(first.id, Buffer.concat([png, Buffer.from([0])])), hasStatus(409));
  await assert.rejects(() => db.objects.put(randomUUID(), Buffer.from("arbitrary")), hasStatus(400));
  await assert.rejects(() => db.objects.get("../../etc/passwd"), hasStatus(400));

  const { GET } = await import("../app/api/media/[id]/route");
  const read = (id: string) => GET(new Request("http://localhost/api/media"), { params: Promise.resolve({ id }) });
  const response = await read(first.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.match(response.headers.get("cache-control") ?? "", /private, no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.equal((await read(randomUUID())).status, 404);

  assert.deepEqual(await db.store.list({
    workSlug: pack.workSlug, visualStyle: "clue_board", channel: "xiaohongshu", search: "西都",
  }), [pack]);
  assert.deepEqual(await db.store.list({ visualStyle: "micro_expression" }), []);
  assert.deepEqual(await db.store.list({ packIds: [] }), []);
  assert.deepEqual(await db.store.list({ packIds: [pack.id], minRate: 0 }), []);
  assert.deepEqual(await db.store.list({ packIds: [pack.id], search: "%' OR 1=1" }), []);
});

test("validates compact drafts, links and stored media before saving", async () => {
  const pack = await draft("draft-checks", "夜".repeat(20));
  const [first, second, copy] = pack.assets;
  await assert.rejects(() => db.store.saveDraft({ ...pack, title: `${pack.title}长` }), hasStatus(400));
  await assert.rejects(() => db.store.saveDraft({ ...pack, title: "西都\n夜宴" }), hasStatus(400));
  const withCopy = (overrides: Partial<Pack["assets"][number]>) => ({
    ...pack, assets: [first, second, { ...copy, ...overrides }],
  });
  await assert.rejects(() => db.store.saveDraft(withCopy({ copyTitle: "多线程\u2028分隔" })), hasStatus(400));
  await assert.rejects(() => db.store.saveDraft(withCopy({ copyBody: "风".repeat(91) })), hasStatus(400));
  await assert.rejects(() => db.store.saveDraft(withCopy({ packId: randomUUID() })), hasStatus(400));
  await assert.rejects(() => db.store.saveDraft({
    ...pack, assets: [{ ...first, mediaUrl: "/api/media/../private" }, second, copy],
  }), hasStatus(400));
  await assert.rejects(() => db.store.saveDraft({
    ...pack, assets: [{ ...first, mediaUrl: `/api/media/${randomUUID()}` }, second, copy],
  }), hasStatus(404));
  assert.deepEqual(await db.store.list(), []);

  const tagged = "风".repeat(90) + "#话题 #线索";
  const taggedPack = await draft("draft-tagged", "风声");
  const savedTags = await db.store.saveDraft({ ...taggedPack, assets: taggedPack.assets.map(asset =>
    asset.slot === "social_copy" ? { ...asset, copyBody: tagged } : asset) });
  assert.equal(savedTags.assets[2].copyBody, tagged);
  const saved = await db.store.saveDraft(withCopy({ copyBody: "风".repeat(90) }));
  assert.equal(saved.assets[2].copyBody, "风".repeat(90));
  assert.equal(saved.visualStyle, "clue_board");
  assert.equal(saved.workTitle, pack.workTitle);
  await assert.rejects(() => db.store.saveDraft(pack), hasStatus(409));
});

test("updates pack status directly with an external post URL and preserves publication history", async () => {
  const publishedDraft = await save("direct-post");
  const approvedDraft = await save("approve");
  const archivedDraft = await save("archive");
  const { POST } = await import("../app/api/packs/route");
  const post = (changes: object[]) => POST(request("/api/packs", { changes }));
  const publish: PackChange = { packId: publishedDraft.id, version: 1, status: "PUBLISHED" };
  const approve: PackChange = { packId: approvedDraft.id, version: 1, status: "APPROVED" };
  const archive: PackChange = { packId: archivedDraft.id, version: 1, status: "ARCHIVED" };

  assert.equal((await post([publish])).status, 400);
  const credentials = new URL("https://example.test/");
  credentials.username = "editor";
  credentials.password = randomUUID();
  for (const externalPostUrl of ["javascript:alert(1)", "//example.test", credentials.href]) {
    assert.equal((await post([{ ...publish, externalPostUrl }])).status, 400);
  }
  const externalPostUrl = "https://example.test/post";
  assert.equal((await post([{ ...approve, externalPostUrl }])).status, 400);
  assert.equal((await post([approve, { ...approve, packId: approve.packId.toUpperCase() }])).status, 400);
  assert.equal((await post([{ ...archive, packId: randomUUID() }, approve])).status, 404);
  assert.equal((await db.store.get(approvedDraft.id))?.status, "DRAFT");

  const response = await post([{ ...publish, externalPostUrl }, approve, archive]);
  assert.equal(response.status, 200);
  const { packs } = await response.json() as { packs: Pack[] };
  const byId = new Map(packs.map((pack) => [pack.id, pack]));
  const published = byId.get(publishedDraft.id);
  assert(published?.publishedAt);
  assert.equal(published.status, "PUBLISHED");
  assert.equal(published.link.externalPostUrl, externalPostUrl);
  assert.equal(byId.get(approvedDraft.id)?.status, "APPROVED");
  assert.equal(byId.get(archivedDraft.id)?.status, "ARCHIVED");
  assert(packs.every(({ version }) => version === 2));

  assert.equal((await post([{ ...approve, version: 2, status: "PUBLISHED", externalPostUrl }])).status, 200);
  assert.equal((await post([{ ...archive, version: 2, status: "APPROVED" }])).status, 409);
  const [afterArchive] = await db.store.update([{ packId: published.id, version: published.version, status: "ARCHIVED" }]);
  assert.equal(afterArchive.publishedAt, published.publishedAt);
  assert.equal(afterArchive.link.externalPostUrl, externalPostUrl);
});

test("locks optimistic batch updates in a consistent order and never applies a partial stale write", async () => {
  const first = await save("pack-first");
  const second = await save("pack-second");
  const changes: PackChange[] = [
    { packId: first.id, version: first.version, status: "APPROVED" },
    { packId: second.id, version: second.version, status: "APPROVED" },
  ];
  const outcomes = await Promise.allSettled([db.store.update(changes), db.store.update([...changes].reverse())]);
  assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = outcomes.find((result) => result.status === "rejected");
  assert(rejected && hasStatus(409)(rejected.reason));

  await assert.rejects(() => db.store.update([
    { packId: first.id, version: first.version + 1, status: "ARCHIVED" },
    { packId: second.id, version: second.version, status: "ARCHIVED" },
  ]), hasStatus(409));
  const after = await db.store.list({ packIds: [first.id, second.id] });
  assert(after.every(({ status, version }) => status === "APPROVED" && version === 2));
});

test("persists Pi JSONL under a six-minute lease and fences stale or expired turns", async () => {
  const id = randomUUID();
  await assert.rejects(() => db.store.acquireSession(id, true), hasStatus(404));
  await assert.rejects(() => db.store.acquireSession("../invalid", false), hasStatus(400));
  const started = Date.now();
  const created = await db.store.acquireSession(id, false);
  assert.equal(created.entries, "");
  assert(Date.parse(created.lease) >= started + 360_000 - 1);
  assert(Date.parse(created.lease) <= Date.now() + 360_000);
  await assert.rejects(() => db.store.acquireSession(id, false), hasStatus(409));
  await assert.rejects(() => db.store.acquireSession(id, true), hasStatus(409));

  const entries = '{"type":"message","content":"会话"}\n';
  await db.store.finishSession(id, created.lease, entries);
  const outcomes = await Promise.allSettled([db.store.acquireSession(id, true), db.store.acquireSession(id, true)]);
  const resumed = outcomes.find((result) => result.status === "fulfilled");
  const busy = outcomes.find((result) => result.status === "rejected");
  assert(resumed);
  assert(busy && hasStatus(409)(busy.reason));
  assert.equal(resumed.value.entries, entries);
  assert(Date.parse(resumed.value.lease) > Date.parse(created.lease));
  await assert.rejects(() => db.store.finishSession(id, created.lease, "stale"), hasStatus(409));

  const expired = await db.pool.query<{ locked_until: Date }>(`
    UPDATE growth.pi_sessions
    SET locked_until = date_trunc('milliseconds', clock_timestamp()) - interval '1 second'
    WHERE session_id = $1 RETURNING locked_until
  `, [id]);
  await assert.rejects(() => db.store.finishSession(id, expired.rows[0].locked_until.toISOString(), "expired"), hasStatus(409));
  const recovered = await db.store.acquireSession(id, true);
  assert.equal(recovered.entries, entries);
  await db.store.finishSession(id, recovered.lease);
  const next = await db.store.acquireSession(id, true);
  assert.equal(next.entries, entries);
  assert(Date.parse(next.lease) > Date.parse(recovered.lease));
  await db.store.finishSession(id, next.lease, "");
  assert.equal((await db.store.acquireSession(id, true)).entries, "");
});

test("authenticates cumulative metrics, rejects stale/invalid batches, and polls a configured snapshot feed", async (context) => {
  const pack = await save("metrics-work");
  const other = await save("metrics-other-work");
  const token = randomUUID();
  setEnv(context, "METRICS_TOKEN", token);
  const { POST } = await import("../app/api/metrics/route");
  const post = (rows: object[], bearer: string = token) => POST(request("/api/metrics", { rows }, bearer));
  const current: MetricsUpdate = {
    utmContent: pack.id, syncedAt: "2026-01-01T00:01:00.000Z",
    clicks: 10, guestTurn1Users: 5, guestTurn2Users: 3, guestTurn3Users: 2, claimedUsers: 4, registeredUsers: 1,
  };
  const upcoming = { ...current, syncedAt: "2026-01-01T00:02:00.000Z", clicks: 20 };
  const otherUpdate = { ...current, utmContent: other.id };

  assert.equal((await post([current], "wrong")).status, 401);
  assert.equal((await post([{ ...current, personalId: "invalid" }])).status, 400);
  assert.equal((await post([{ ...current, guestTurn3Users: 4 }])).status, 400);
  assert.equal((await post([{ ...current, claimedUsers: 6 }])).status, 400);
  assert.equal((await post([{ ...current, guestTurn2Users: 15 }])).status, 400);
  assert.equal((await post([current, current])).status, 400);
  assert.equal((await post([current])).status, 200);
  assert.equal((await post([current])).status, 200);
  assert.equal((await post([upcoming, { ...current, utmContent: randomUUID() }])).status, 404);
  assert.equal((await db.store.get(pack.id))?.link.clicks, 10);
  assert.equal((await db.store.get(pack.id))?.link.guestTurn3Users, 2);
  assert.equal((await db.store.get(pack.id))?.link.claimedUsers, 4);
  assert.equal((await post([otherUpdate, { ...current, clicks: 12 }])).status, 409);
  assert.equal((await db.store.get(other.id))?.link.clicks, 0);
  const legacy = { ...upcoming, guestTurn2Users: 5, registeredUsers: 5, claimedUsers: undefined };
  assert.equal((await post([legacy])).status, 409);
  await db.store.metrics([legacy], true);
  assert.equal((await db.store.get(pack.id))?.link.clicks, 10);
  assert.equal((await post([upcoming])).status, 200);
  assert.equal((await post([current])).status, 409);
  assert.equal((await post([{ ...upcoming, clicks: 18, syncedAt: "2026-01-01T00:03:00.000Z" }])).status, 409);
  assert.equal((await db.store.list({ packIds: [pack.id], minRate: 0.25 })).length, 1);
  assert.equal((await db.store.list({ packIds: [pack.id], minRate: 0.26 })).length, 0);

  let polledToken: string | undefined;
  const endpoint = await localServer(context, async (request, response) => {
    polledToken = request.headers.authorization;
    response.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ rows: [current, otherUpdate] }));
  });
  const feedToken = randomUUID();
  setEnv(context, "PLAYER_METRICS_URL", endpoint);
  setEnv(context, "PLAYER_METRICS_TOKEN", feedToken);
  await db.syncPlayerMetrics();
  assert.equal(polledToken, `Bearer ${feedToken}`);
  assert.equal((await db.store.get(other.id))?.link.clicks, 10);
  assert.equal((await db.store.get(pack.id))?.link.clicks, 20);
});

test("queries first live releases within the current Shanghai calendar day", async (context) => {
  assert.deepEqual(await db.todayReleases(), [{ workSlug: "kusuriya-s3-2026", chapterSlug: "episode-11" }]);
  setEnv(context, "OPS_DEMO", "0");
  setEnv(context, "CONTENT_RELEASE_DATABASE_URL", "");
  assert.equal(await db.todayReleases(), undefined);

  await db.pool.query(`
    CREATE TABLE public.knowledge_episode_revisions (
      work text NOT NULL, chapter text NOT NULL, revision integer NOT NULL,
      released_at timestamptz NOT NULL, publication jsonb,
      PRIMARY KEY(work, chapter, revision)
    );
    WITH day AS (
      SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS start
    )
    INSERT INTO public.knowledge_episode_revisions
    SELECT work, chapter, revision, day.start + time_offset, CASE WHEN live THEN '{}'::jsonb END
    FROM day CROSS JOIN (VALUES
      ('new-work', 'episode-1', 1, interval '0 seconds', true),
      ('new-work', 'episode-1', 2, interval '0 seconds', true),
      ('new-work', 'episode-2', 1, interval '-1 second', true),
      ('new-work', 'episode-2', 2, interval '0 seconds', true),
      ('new-work', 'episode-3', 1, interval '0 seconds', true),
      ('new-work', 'episode-3', 2, interval '0 seconds', false),
      ('new-work', 'episode-4', 1, interval '1 day', true)
    ) AS sample(work, chapter, revision, time_offset, live);
  `);
  process.env.CONTENT_RELEASE_DATABASE_URL = pg.url;
  assert.deepEqual(await db.todayReleases(), [{ workSlug: "new-work", chapterSlug: "episode-1" }]);
  await db.pool.query(`
    INSERT INTO public.knowledge_episode_revisions (work, chapter, revision, released_at, publication)
    VALUES ('../bad', 'episode-1', 1, now(), '{}'::jsonb)
  `);
  await assert.rejects(() => db.todayReleases(), hasStatus(503));
});

test("cancels a Pi turn, refuses concurrent reuse and unlocks the same session for the next turn", { timeout: 30_000 }, async () => {
  const { runChat } = await import("../src/server/pi");
  const signal = new AbortController();
  const events: import("../src/contracts/ops-types").OpsEvent[] = [];
  const turn = runChat({ message: "/pack 制作双图", provider: "gemini", mode: "studio" }, (event) => {
    events.push(event);
    if (event.type === "tool" && event.phase === "start") signal.abort();
  }, signal.signal);
  const first = events[0];
  assert(first?.type === "session");
  const next = { message: "/assets", sessionId: first.sessionId, provider: "openai", mode: "gallery" } as const;
  const duplicate: typeof events = [];
  await runChat(next, event => duplicate.push(event), AbortSignal.timeout(10_000));
  assert.deepEqual(duplicate.map(event => event.type), ["session", "error", "done"]);
  await turn;
  assert(signal.signal.aborted);
  assert.equal(events.at(-1)?.type, "done");
  assert.equal(events.filter(event => event.type === "done").length, 1);
  const resumed: typeof events = [];
  await runChat(next, event => resumed.push(event), AbortSignal.timeout(10_000));
  assert.deepEqual(resumed.filter(event => event.type === "error"), []);
  assert(resumed.some(event => event.type === "artifact" && event.artifact.kind === "records"));
  assert.equal(resumed.at(-1)?.type, "done");
  assert.equal((await db.store.list()).length, 0);
});

test("a Magpie turn retains its lease throughout slow image delivery", async t => {
  const old = process.env;
  process.env = { ...old, OPS_DEMO: "0", MAGPIE_BASE_URL: "http://127.0.0.1:3425/v1" };
  t.after(() => { process.env = old; });
  const { timeouts } = await import("../src/server/timeouts");
  const { imageMs, turnMs, leaseMs } = timeouts();
  assert.ok(imageMs > 180_000 && turnMs > imageMs && leaseMs > turnMs);
  const id = randomUUID();
  const start = Date.now();
  const { lease } = await db.store.acquireSession(id, false);
  assert.ok(Date.parse(lease) >= start + leaseMs - 1);
  await db.store.finishSession(id, lease);
  const next = await db.store.acquireSession(id, true);
  assert.ok(Date.parse(next.lease) > Date.parse(lease));
  await db.store.finishSession(id, next.lease);
});

test("durable jobs deduplicate, fence claims, recover after restart and block premature decisions",async()=>{
 const {apply,claim,snapshot}=await import("../src/server/batch/queue");
 const {assess}=await import("../src/server/batch/worker");
 const check={facts:true,character:true,layout:true,safety:true};
 const report={score:92,approved:true,checks:check,why:"画面清晰，与剧情一致"};
 assert(assess(report).approved);
 assert(!assess({...report,score:79}).approved);
 assert(!assess({...report,checks:{...check,safety:false}}).approved);
 assert.throws(()=>assess({score:100}));
 const {highlights,conflicts,questions,...episode}=(await import("../src/server/pi/fixtures")).demoEpisodes[0];
 const models={text:"demo/standard",image:"demo/poster"};
 const job={variant:0,group:"角色视角",episode,channel:"xiaohongshu"};
 const batchId=randomUUID();
 const submit={action:"enqueue",batchId,models,jobs:[job]};
 await Promise.all([apply(submit,"a"),apply(submit,"a")]);
 assert.equal((await snapshot()).jobs.length,1);
 const claims=(await Promise.all([claim(),claim()])).filter(Boolean);
 assert.equal(claims.length,1);
 const [first]=claims;
 await db.pool.query("update batch.jobs set expires=now()-interval '1 minute'");
 const next=await claim();
 assert.equal(next.id,first.id);
 assert.notEqual(next.lease,first.lease);
 const p=await save("queue-test");
 await db.pool.query("update batch.jobs set id=$1,state='checking'",[p.id]);
 const item={packId:p.id,version:p.version};
 await assert.rejects(db.store.update([{...item,status:"APPROVED"}]),hasStatus(409));
 await assert.rejects(db.store.update([{...item,status:"PUBLISHED",externalPostUrl:"https://example.org/p"}]),hasStatus(409));
 await assert.rejects(apply({action:"return",items:[item],reason:" "},"editor"),hasStatus(400));
 const other=await save("another-test");
 await assert.rejects(apply({action:"return",items:[item,{packId:other.id,version:99}],reason:"缺少线索"},"a"),hasStatus(409));
 assert.equal((await db.store.get(p.id))?.status,"DRAFT");
 await apply({action:"return",items:[item],reason:"补充线索"},"editor");
 assert.equal((await db.store.get(p.id))?.status,"RETURNED");
 assert.equal((await snapshot()).returns[0].reason,"补充线索");
 await assert.rejects(db.store.update([{...item,version:2,status:"APPROVED"}]),hasStatus(409));
 const rework={...submit,batchId:randomUUID(),jobs:[{variant:1,group:"修订",sourceId:p.id,version:2}]};
 await apply(rework,"editor");
 await assert.rejects(apply({...rework,batchId:randomUUID()},"editor"),hasStatus(409));
 const child=(await snapshot()).jobs.find(j=>j.rework)!;
 assert.equal(child.sourceId,p.id);
 await apply({action:"cancel",batchId:child.batchId},"editor");
 assert.equal((await snapshot()).jobs.find(j=>j.id===child.id)?.state,"cancelled");
 await apply({action:"retry",id:child.id,models},"editor");
 assert.equal((await claim()).spec.reason,"补充线索");
});

test("newsroom decisions lock the full selection, reject stale or duplicate rows and log each action", async t => {
  const {POST} = await import("../app/api/newsroom/route");
  const previous = process.env.OPS_DISCOVERY_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.OPS_DISCOVERY_MODE;
    else process.env.OPS_DISCOVERY_MODE = previous;
  });
  process.env.OPS_DISCOVERY_MODE = "active";
  const send = async (body: object, actor = "editor") => (await POST(new Request("http://localhost/api/newsroom", {
    method: "POST", headers: {"x-folio-ops-email":actor}, body:JSON.stringify(body),
  }))).status;
  await db.pool.query(`insert into discovery.editions(work,chapter,episode,source,stage,copy)
    values ('ops-test','one',1,'{}','decision',null), ('ops-test','two',2,'{}','decision','{}'),
           ('ops-test','three',3,'{}','decision',null)`);
  const items = ["one","two"].map(chapter=>({work:"ops-test",chapter,stage:"decision",version:1}));
  const defer = {action:"defer",items};
  assert.equal(await send(defer,""),403);
  assert.equal(await send({action:"restore",items}),400);
  assert.equal(await send({...defer,items:[items[0],items[0]]}),400);
  assert.equal(await send({...defer,items:[items[0],{...items[1],version:2}]}),409);
  const states = async () => (await db.pool.query("select stage from discovery.editions where work='ops-test' order by episode")).rows.map(r=>r.stage);
  assert.deepEqual(await states(),["decision","decision","decision"]);
  const codes = await Promise.all([send(defer),send({...defer,items:[...items].reverse()})]);
  assert.deepEqual(codes.sort(),[200,409]);
  assert.deepEqual(await states(),["deferred","deferred","decision"]);
  const held = items.map(item=>({...item,version:2,stage:"deferred"}));
  assert.equal(await send({...defer,items:held}),409);
  assert.equal(await send({action:"retry",items:held}),200);
  assert.equal(await send({action:"defer",...items[0],chapter:"three"}),200);
  assert.deepEqual(await states(),["queued","art","deferred"]);
  assert.equal((await db.pool.query("select * from discovery.edition_log where work='ops-test' and detail->>'actor'='editor'")).rowCount,5);
});

test("deletes packs, dependent records, poster bases and exclusive images while sparing shared objects and active jobs", async (context) => {
  const { DELETE } = await import("../app/api/packs/route");
  const remove = (body: object) => DELETE(new Request("http://localhost/api/packs", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));

  const target = await save("delete-target");
  const other = await save("delete-other");
  const targetCover = target.assets.find((asset) => asset.slot === "slide_1_meme")!;
  const targetSlide2 = target.assets.find((asset) => asset.slot === "slide_2_chat")!;
  const exclusiveBase = randomUUID();
  const sharedBase = randomUUID();
  await db.objects.put(exclusiveBase, png);
  await db.objects.put(sharedBase, png);

  const otherCover = other.assets.find((asset) => asset.slot === "slide_1_meme")!;
  await db.pool.query(
    "INSERT INTO growth.poster_bases(cover_id, base_id, reference_ids, layout) VALUES ($1, $2, $3, 'notes'), ($4, $5, $6, 'notes')",
    [targetCover.id, exclusiveBase, [], otherCover.id, sharedBase, []],
  );
  await db.pool.query(
    "INSERT INTO growth.visual_references(id, work_slug, character_slug, chapter_slug, kind, label) VALUES ($1, 'delete-target', 'maomao', 'episode-11', 'frame', 'ref')",
    [targetSlide2.id],
  );
  await db.pool.query(
    "INSERT INTO discovery.lookbook(work, digest, object_id, description) VALUES ('delete-target', 'digest-1', $1, 'shared')",
    [sharedBase],
  );
  await db.pool.query(
    "INSERT INTO batch.returns(pack_id, reason, reviewer) VALUES ($1, '重做', 'editor')",
    [target.id],
  );
  const jobId = randomUUID();
  await db.pool.query(
    "INSERT INTO batch.jobs(id, batch_id, ordinal, spec, source_id, rework, state) VALUES ($1, $2, 0, '{}', $3, true, 'running')",
    [jobId, randomUUID(), target.id],
  );
  context.after(async () => {
    await db.pool.query("DELETE FROM growth.poster_bases WHERE cover_id = ANY($1::uuid[])", [[targetCover.id, otherCover.id]]);
    await db.pool.query("DELETE FROM growth.visual_references WHERE id = $1", [targetSlide2.id]);
    await db.pool.query("DELETE FROM discovery.lookbook WHERE work = 'delete-target' AND digest = 'digest-1'");
  });

  // Fails closed on missing, stale version, and active rework job
  assert.equal((await remove({ packId: randomUUID(), version: 1 })).status, 404);
  assert.equal((await remove({ packId: target.id, version: 2 })).status, 409);
  assert.equal((await remove({ packId: target.id, version: 1 })).status, 409);

  // Mark rework job cancelled so deletion may proceed and null source_id
  await db.pool.query("UPDATE batch.jobs SET state = 'cancelled' WHERE id = $1", [jobId]);
  const res = await remove({ packId: target.id, version: 1 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { deleted: target.id, failedObjectIds: [] });

  assert.equal(await db.store.get(target.id), null);
  assert.equal((await db.pool.query("SELECT 1 FROM batch.returns WHERE pack_id = $1", [target.id])).rowCount, 0);
  assert.equal((await db.pool.query("SELECT source_id FROM batch.jobs WHERE id = $1", [jobId])).rows[0].source_id, null);
  assert.equal((await db.pool.query("SELECT 1 FROM growth.poster_bases WHERE cover_id = $1", [targetCover.id])).rowCount, 0);
  await assert.rejects(() => db.objects.get(targetCover.id), hasStatus(404));
  await assert.rejects(() => db.objects.get(exclusiveBase), hasStatus(404));
  // Referenced by visual_references and lookbook -> must NOT be deleted
  assert.deepEqual(await db.objects.get(targetSlide2.id), png);
  assert.deepEqual(await db.objects.get(sharedBase), png);

  // Also test failed object cleanup is surfaced honestly after DB delete
  const failing = await save("delete-partial-fail");
  const failingCover = failing.assets.find((asset) => asset.slot === "slide_1_meme")!;
  const failingSlide2 = failing.assets.find((asset) => asset.slot === "slide_2_chat")!;
  const originalRemove = db.objects.remove;
  db.objects.remove = async (id: string) => {
    if (id === failingCover.id) throw new Error("simulated r2 failure");
    return originalRemove(id);
  };
  try {
    const partial = await remove({ packId: failing.id, version: 1 });
    assert.equal(partial.status, 200);
    assert.deepEqual(await partial.json(), { deleted: failing.id, failedObjectIds: [failingCover.id] });
    assert.equal(await db.store.get(failing.id), null);
    await assert.rejects(() => db.objects.get(failingSlide2.id), hasStatus(404));
    assert.deepEqual(await db.objects.get(failingCover.id), png);
  } finally {
    db.objects.remove = originalRemove;
    await db.objects.remove(failingCover.id);
  }
});
