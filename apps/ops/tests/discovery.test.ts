import assert from "node:assert/strict";
import { test } from "node:test";
import { startPostgres } from "../scripts/postgres";
import type { InventoryWork, SourceRecord, Task } from "../src/contracts/discovery";
import { handleDatabase } from "../src/server/db/binding";
import { databaseBridgeUrl } from "../src/server/db/bridge";
import { localDiscovery } from "../src/server/db/discovery";
import { migrate, pool, withDatabase } from "../src/server/db/postgres";
import { board, getTask, knowledge, runDiscovery, updateTask, withTaskAction } from "../src/server/discovery";
import { hotCandidates, type CalendarWork } from "../src/server/discovery/sources";

const start = "2025-12-13T00:30:00.000Z";
const later = (minutes: number) => new Date(Date.parse(start) + minutes * 60_000);
const alice = "alice@example.test";
const bob = "bob@example.test";

test("discovery isolates shadow and active, finds missing episodes below top 20, and closes editor and mail tasks", async (context) => {
  const pg = await startPostgres();
  context.after(pg.stop);
  await withDatabase(pg.url, migrate);
  const config: Record<string, string> = {
    OPS_DB_BRIDGE: "1",
    OPS_DISCOVERY_MODE: "shadow",
    KNOWLEDGE_OPS_URL: "https://knowledge.test",
    KNOWLEDGE_DISCOVERY_TOKEN: "collector-token",
    KNOWLEDGE_EDITOR_TOKEN: "editor-token",
    KNOWLEDGE_OPS_CF_CLIENT_ID: "knowledge-access-id",
    KNOWLEDGE_OPS_CF_CLIENT_SECRET: "knowledge-access-secret",
    OPS_DISCOVERY_BANGUMI_URL: "https://bangumi.test",
    OPS_DISCOVERY_BANGUMI_DATA_URL: "https://data.test/current.json",
    OPS_DISCOVERY_ACCESS_ACCOUNT_ID: "account",
    OPS_DISCOVERY_ACCESS_GROUP_ID: "group",
    OPS_DISCOVERY_ACCESS_API_TOKEN: "access-token",
    OPS_DISCOVERY_ACCESS_API_URL: "https://access.test/client/v4",
    OPS_DISCOVERY_RESEND_API_KEY: "resend-token",
    OPS_DISCOVERY_RESEND_URL: "https://resend.test/emails",
    OPS_DISCOVERY_MAIL_FROM: "Folio <folio@example.test>",
    OPS_DISCOVERY_ORIGIN: "https://ops.test",
    CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
    CF_ACCESS_AUD: "aud",
    OPS_DISCOVERY_MAIL_ENABLED: "1",
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key];
    process.env[key] = value;
    context.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let recipients = [alice, bob, "ALICE@example.test"];
  let delayAlice = false;
  let authBroken = false;
  let calendarFailure = false;
  let missing = [9, 10, 11, 12];
  let inventoryCalls = 0;
  let bindCalls = 0;
  const mail: { id: string; to: string; text: string; ok: boolean }[] = [];
  const requests: string[] = [];
  const ingested: { source: string; scope: string; records: SourceRecord[] }[] = [];
  const works: InventoryWork[] = [
    { work: "outside-top", externalWorkId: "31", title: "前二十名外", active: true,
      episodes: [
        { episode: 9, chapter: "episode-9", live: false, withdrawn: true, revision: 2 },
        { episode: 10, chapter: "episode-10", live: true, withdrawn: false, revision: 5,
          airedAt: "2025-12-10T12:00:00.000Z" },
        { episode: 12, chapter: "episode-12", live: true, withdrawn: false, revision: 8 },
      ],
    },
    { work: "quiet", externalWorkId: "99", title: "低活跃", active: true, updatedAt: "2020-01-01T00:00:00Z", episodes: [] },
    { work: "unbound", title: "未绑定", active: true, episodes: [] },
  ];
  context.mock.method(globalThis, "fetch", async (target: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(target, init);
    if (request.url === databaseBridgeUrl) return handleDatabase(request, pg.url);
    const url = new URL(request.url);
    requests.push(request.url);
    if (url.host === "knowledge.test") {
      assert.equal(request.headers.get("cf-access-client-id"), "knowledge-access-id");
      assert.equal(request.headers.get("cf-access-client-secret"), "knowledge-access-secret");
      const operation = url.pathname.split("/").at(-1);
      const body = await request.json();
      if (operation === "inventory") {
        assert.equal(request.headers.get("authorization"), "Bearer collector-token");
        inventoryCalls++;
        return Response.json({ works });
      }
      if (operation === "ingest") {
        assert.equal(request.headers.get("authorization"), "Bearer collector-token");
        ingested.push(body);
        return Response.json({ ok: true });
      }
      if (operation === "bind") {
        assert.equal(request.headers.get("authorization"), "Bearer editor-token");
        assert.equal(request.headers.get("x-folio-ops-email"), alice);
        assert(request.headers.has("idempotency-key"));
        bindCalls++;
        return Response.json({ work: body.work });
      }
      throw new Error("unexpected knowledge operation");
    }
    assert.equal(request.headers.get("cf-access-client-id"), null);
    assert.equal(request.headers.get("cf-access-client-secret"), null);
    if (url.host === "bangumi.test" && url.pathname === "/calendar") {
      assert(inventoryCalls > 0);
      if (calendarFailure) return Response.json({ sensitive: "must not leave upstream" }, { status: 429, headers: { "retry-after": "300" } });
      return Response.json([{ weekday: { id: 6 }, items: Array.from({ length: 33 }, (_, slot) => ({
        id: slot + 1, type: 2, name: `番剧 ${slot + 1}`, air_date: "2025-12-01", collection: { doing: 400 - slot },
      })) }]);
    }
    if (url.host === "bangumi.test" && url.pathname.startsWith("/v0/subjects/")) {
      const id = Number(url.pathname.split("/").at(-1));
      return Response.json({ id, type: 2, name: "已核对作品", date: "2025-12-01" });
    }
    if (url.host === "bangumi.test" && url.pathname === "/v0/episodes") {
      const work = Number(url.searchParams.get("subject_id"));
      const all = work === 31 ? missing.map((ep) => ({
        id: 3100 + ep, type: 0, subject_id: work, ep, sort: ep, name: `第 ${ep} 集`, airdate: "2025-12-13",
      })) : [];
      // Make responses shorter than the requested page, exercising continuation until total.
      const offset = Number(url.searchParams.get("offset"));
      return Response.json({ total: all.length, data: all.slice(offset, offset + 2) });
    }
    if (url.host === "data.test") {
      return Response.json({ siteMeta: { platform: { type: "onair", urlTemplate: "https://platform.test/{{id}}", regions: ["CN"] } },
        items: [{
          type: "tv", title: "前二十名外", lang: "ja", begin: "2025-12-01T10:00:00+09:00",
          sites: [{ site: "bangumi", id: "31" }, {
            site: "platform", id: "abc", begin: "2025-12-01T10:00:00+08:00",
            episodes: [{ externalEpisodeId: "3111", episode: 11, status: "aired", airedAt: "2025-12-12T12:00:00+08:00",
              url: "https://platform.test/episode/11" },
              // Conflicting IDs require intervention, missing evidence alone stays in tracking.
              ...[13, 14, 15].map(ep => ({ externalEpisodeId: String(3100 + ep), episode: ep + 100, status: "scheduled" }))],
          }],
        }],
      });
    }
    if (url.host === "access.test") {
      assert.equal(url.pathname, "/client/v4/accounts/account/access/groups/group");
      assert.equal(request.headers.get("authorization"), "Bearer access-token");
      return Response.json({ success: true, result: { id: "group", include: authBroken ? [{ email_domain: { domain: "example.test" } }]
        : recipients.map((email) => ({ email: { email } })), require: [], exclude: [] } });
    }
    if (url.host === "resend.test" && url.pathname === "/emails" && request.method === "POST") {
      assert.equal(request.headers.get("authorization"), "Bearer resend-token");
      const payload = await request.json();
      assert.equal(payload.to.length, 1);
      const id = request.headers.get("idempotency-key")!;
      assert.match(id, /^folio-discovery\/[a-f0-9-]+$/u);
      const ok = payload.to[0] !== alice || !delayAlice;
      mail.push({ id, to: payload.to[0], text: payload.text, ok });
      return ok ? Response.json({ id: id.split("/")[1] }) : Response.json({ error: "upstream details" }, { status: 500 });
    }
    if (url.host === "resend.test" && url.pathname.startsWith("/emails/")) return Response.json({ last_event: "delivered" });
    throw new Error("unexpected request " + request.url);
  });

  assert.equal((await runDiscovery(later(0))).works, 2);
  assert.deepEqual((await board()).tasks.map(({ id, status }) => [id, status]).sort(),
    [["episode:31:3110", "published"], ["episode:31:3111", "pending"], ["mapping:unbound", "review"]]);
  assert.equal(ingested.length, 0);
  assert.equal(mail.length, 0);
  const shadow = await getTask("episode:31:3111");
  assert(shadow);
  await assert.rejects(updateTask({ id: shadow.id, version: shadow.version, actor: alice, action: "claim" }),
    { status: 403 });

  process.env.OPS_DISCOVERY_MODE = "active";
  assert.deepEqual((await board()).tasks, []);
  const first = await runDiscovery(later(0));
  assert.deepEqual(first, { mode: "active", works: 2, completed: 4, failures: 0, moreDue: false });
  assert(requests.some((url) => url.includes("subject_id=31") && url.includes("offset=2")));
  assert(requests.some((url) => url.includes("subject_id=99")));
  assert(ingested.some((batch) => batch.source === "bangumi-data" && batch.records.some((record) =>
    record.record_key === "3111:schedule:CN" && record.payload.aired_at === "2025-12-12T04:00:00.000Z")));
  assert(ingested.some((batch) => batch.scope === "episodes:31" && batch.records.some((record) => record.episode === 11)));
  assert.equal((await getTask("episode:31:3110"))?.status, "published");
  assert.equal(await getTask("episode:31:3112"), undefined, "a prior release without verified time is not a promotion task");
  assert.equal(await getTask("episode:31:3109"), undefined, "a prior withdrawal never reappears as a task");
  assert.equal(mail.length, 0);

  await runDiscovery(later(31));
  assert.equal(mail.length, 2);
  assert.deepEqual(new Set(mail.map(({ to }) => to)), new Set([alice, bob]));
  assert(mail.every(({ text }) => text.includes("https://ops.test/?task=episode%3A31%3A3111")));
  assert(mail.every(({ text }) => !text.includes("3110")));
  await runDiscovery(later(32));
  assert.equal(mail.length, 2);

  missing = [9, 10, 11, 12, 13];
  delayAlice = true;
  await runDiscovery(later(62));
  const review = await getTask("episode:31:3113");
  assert.equal(review?.status, "review");
  assert.equal(review?.airedAt, undefined);
  const failed = mail.find(({ ok }) => !ok);
  assert(failed);
  assert.match(failed.text, /第 13 集（待核实）/u);
  assert.equal(mail.length, 4);
  recipients = [bob];
  delayAlice = false;
  await runDiscovery(later(68));
  assert.equal(mail.length, 4, "an editor removed from Access receives no retry");

  recipients = [alice];
  missing = [...missing, 14];
  delayAlice = true;
  await runDiscovery(later(93));
  const retry = mail.at(-1)!;
  assert.equal(retry.ok, false);
  delayAlice = false;
  await runDiscovery(later(99));
  assert.deepEqual(mail.at(-1), { ...retry, ok: true });
  assert.equal((await board()).warnings.length, 0);

  assert(review);
  const badTime = { id: review.id, version: review.version, actor: alice, action: "confirm" as const,
    airedAt: "2025-12-12", evidenceUrl: "https://platform.test/episode/13" };
  await assert.rejects(updateTask(badTime), { status: 422 });
  const confirm = { ...badTime, airedAt: "2025-12-12T23:00:00+08:00" };
  const confirmed = await updateTask(confirm);
  assert.equal(confirmed.status, "claimed");
  assert.equal(confirmed.airedAt, "2025-12-12T15:00:00.000Z");
  assert.deepEqual(await updateTask(confirm), confirmed);
  await assert.rejects(updateTask({ id: review.id, actor: bob, action: "ignore", version: confirmed.version }), { status: 409 });
  assert(ingested.some((batch) => batch.source === "bangumi" && batch.records.some((record) =>
    record.record_key === "3113:schedule:CN-editor")));

  const publication = { id: confirmed.id, version: confirmed.version, actor: alice, action: "publish" as const, key: "fixture-publish" };
  const published = await withTaskAction(publication, async () => ({ result: { ok: true }, releaseRevision: 1 }));
  assert.equal(published.task.status, "published");
  assert.equal(published.task.releaseRevision, 1);
  assert.deepEqual(await withTaskAction(publication, async () => assert.fail("a completed action must not repeat")), { task: published.task });
  const withdrawal = await withTaskAction({ ...publication, version: published.task.version, action: "withdraw" },
    async () => ({ result: {}, releaseRevision: 2 }));
  assert.equal(withdrawal.task.status, "withdrawn");
  assert.equal(withdrawal.task.releaseRevision, 2);

  const mapping = await getTask("mapping:unbound") as Task;
  const binding = { id: mapping.id, actor: alice, action: "bind" as const, version: mapping.version, externalWorkId: "101",
    evidenceUrl: "https://bgm.tv/subject/101" };
  const bound = await updateTask(binding);
  assert.equal(bound.status, "published");
  assert.equal(bound.externalWorkId, "101");
  assert.deepEqual(await updateTask(binding), bound);
  assert.equal(bindCalls, 1);

  const sentBeforeMixedRules = mail.length;
  authBroken = true;
  missing = [...missing, 15];
  await runDiscovery(later(124));
  assert.equal(mail.length, sentBeforeMixedRules);
  assert.match((await board()).warnings.join(" "), /邮箱组/u);

  calendarFailure = true;
  authBroken = false;
  await runDiscovery(later(365));
  await runDiscovery(later(371));
  assert.match((await board()).warnings.join(" "), /Bangumi 日历：来源限流/u);
  assert.equal((await getTask("episode:31:3113"))?.status, "withdrawn");

  const stored = await withDatabase(pg.url, () => pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM discovery.mail_deliveries WHERE status='canceled'"));
  assert.equal(stored.rows[0].count, 1);
  const snapshots = await withDatabase(pg.url, () => pool.query(
    "SELECT key,snapshot FROM discovery.jobs WHERE mode='active' AND kind='episodes' ORDER BY key"));
  assert.deepEqual(snapshots.rows, [
    { key: "episodes:31", snapshot: { regularEpisodes: [9, 10, 11, 12, 13, 14, 15], confirmedAiredEpisodes: [11] } },
    { key: "episodes:99", snapshot: { regularEpisodes: [], confirmedAiredEpisodes: [] } },
  ]);
  const beforeBadTransport = requests.length;
  process.env.KNOWLEDGE_OPS_URL = "http://127.knowledge.test";
  await assert.rejects(knowledge("inventory", {}), { status: 503 });
  process.env.KNOWLEDGE_OPS_URL = config.KNOWLEDGE_OPS_URL;
  delete process.env.KNOWLEDGE_OPS_CF_CLIENT_SECRET;
  await assert.rejects(knowledge("inventory", {}), { status: 503 });
  assert.equal(requests.length, beforeBadTransport);
  process.env.KNOWLEDGE_OPS_CF_CLIENT_SECRET = config.KNOWLEDGE_OPS_CF_CLIENT_SECRET;
  delete process.env.KNOWLEDGE_EDITOR_TOKEN;
  assert.deepEqual(await knowledge("inventory", {}), { works });
  await assert.rejects(knowledge("state", {}), { status: 503 });
});

test("discovery leases are exclusive, expire and reject obsolete owners", async (context) => {
  const pg = await startPostgres();
  context.after(pg.stop);
  await withDatabase(pg.url, async () => {
    await migrate();
    const attempts = await Promise.all([localDiscovery.start("active", start), localDiscovery.start("active", start)]);
    assert.equal(attempts.filter(Boolean).length, 1);
    const first = attempts.find(Boolean)!;
    const [claimed] = await localDiscovery.claim("active", first, start, "calendar", 1);
    assert(claimed);
    await pool.query("UPDATE discovery.runs SET lease_until=clock_timestamp()-interval '1 second'");
    await pool.query("UPDATE discovery.jobs SET lease_until=clock_timestamp()-interval '1 second'");
    const next = await localDiscovery.start("active", start);
    assert(next);
    const [reclaimed] = await localDiscovery.claim("active", next, start, "calendar", 1);
    assert.notEqual(claimed.lease, reclaimed.lease);
    await assert.rejects(localDiscovery.complete("active", first, claimed, { now: start, nextAt: start, tasks: [] }), { status: 409 });
    const hot = [1, 2, 3, 4, 5, 6].map((id) => ({
      id: `hot:${id}`, kind: "hot" as const, status: "pending" as const, title: `番剧 ${id}`, externalWorkId: String(id),
    }));
    await localDiscovery.complete("active", next, reclaimed, { now: start, nextAt: later(360).toISOString(), tasks: hot });
    await localDiscovery.finish("active", next, start);
    assert.equal((await localDiscovery.board("active")).tasks.length, 5);
    const batch = await pool.query("SELECT kind,ready_at FROM discovery.mail_batches");
    assert.deepEqual(batch.rows, [{ kind: "hot", ready_at: new Date("2025-12-14T01:00:00Z") }]);
    assert.equal((await localDiscovery.deliveries("2025-12-14T00:59:00.000Z", [alice], 12)).length, 0);
    const deliveries = await localDiscovery.deliveries("2025-12-14T01:00:00.000Z", [alice], 12);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].tasks.length, 5);
  });
});

test("popularity compares valid matching subject observations", () => {
  const works: CalendarWork[] = Array.from({ length: 35 }, (_, slot) => ({
    id: String(slot + 1), title: `作品 ${slot + 1}`, originalTitle: "", date: "", watching: 40 - slot, weekdays: [1],
  }));
  const previous = {
    at: later(-360).toISOString(),
    items: [{ id: "1", rank: 19 }, { id: "22", rank: 34 }, { id: "3", rank: 16 }],
  };
  const result = hotCandidates(works, start, [previous], new Set(["3"]));
  assert.deepEqual(result.tasks.map(({ externalWorkId, rank, rankDelta }) => [externalWorkId, rank, rankDelta]),
    [["1", 1, 18], ["22", 22, 12]]);
  assert.equal(hotCandidates(works.map((work) => ({ ...work, watching: undefined })), start, [previous], new Set()).tasks.length, 0);
});

test("mail batches share compact task previews and retry the original payload", async (context) => {
  const pg = await startPostgres();
  context.after(pg.stop);
  await withDatabase(pg.url, async () => {
    await migrate();
    const run = await localDiscovery.start("active", start);
    assert(run);
    const [job] = await localDiscovery.claim("active", run, start, "calendar", 1);
    const tasks = Array.from({ length: 37 }, (_, index) => ({
      id: `episode:1:${100 + index}`, kind: "episode" as const, status: "review" as const, title: "作品",
      episode: index + 1, summary: "梗概".repeat(1100),
    }));
    await localDiscovery.complete("active", run, job, { now: start, nextAt: later(360).toISOString(), tasks });
    await localDiscovery.finish("active", run, start);
    const deliveries = await localDiscovery.deliveries(start, [alice, bob], 12);
    assert.equal(deliveries.length, 2);
    for (const delivery of deliveries) {
      assert.equal(delivery.taskCount, 37);
      assert.equal(delivery.tasks.length, 35);
      assert.deepEqual(delivery.tasks[0], { id: "episode:1:100", title: "作品", episode: 1, status: "review" });
      assert.equal(delivery.tasks[34].id, "episode:1:134");
    }
    const result = await pool.query("SELECT tasks FROM discovery.mail_deliveries");
    assert.deepEqual(result.rows, [{ tasks: [] }, { tasks: [] }]);
    const delivery = deliveries.find(({ recipient }) => recipient === alice)!;
    const payload = { from: bob, to: [alice], subject: "追更待办", text: "首次投递" };
    await localDiscovery.beginDelivery(delivery.id, delivery.lease, start, payload);
    await localDiscovery.finishDelivery(delivery.id, delivery.lease, start, "queued");
    await pool.query(`
      UPDATE discovery.tasks SET value=value||'{"status":"ignored"}'::jsonb WHERE id='episode:1:100'`);
    const [retry] = await localDiscovery.deliveries(later(6).toISOString(), [alice, bob], 12);
    assert.equal(retry.id, delivery.id);
    assert.equal(retry.taskCount, 36);
    assert.equal(retry.tasks[0].id, "episode:1:101");
    assert.deepEqual(retry.payload, payload);
  });
});

test("routine reviews are silent, then become actionable exactly once when proof arrives", async context => {
  const { routeReview } = await import("../src/contracts/triage");
  const candidate = { id: "episode:42:88", work: "show", kind: "episode" as const, title: "剧集",
    chapter: "opening", episode: 1, externalEpisodeId: "88", status: "review" as const, reason: "暂缺国内分集播出凭据" };
  const task = { ...candidate, version: 1, updatedAt: start };
  assert.equal(routeReview(task), "tracking");
  assert.equal(routeReview({ ...task, historical: true }), "archive");
  assert.equal(routeReview({ ...task, historical: true, hasCatalogueCopy: true }), "catalogue");
  assert.equal(routeReview({ ...task, assignee: alice }), undefined);
  assert.equal(routeReview({ ...task, reason: "地区排期匹配存在冲突" }), undefined);
  const special = { ...task, episode: undefined, reason: "特别篇、总集篇或集号不明确" };
  assert.equal(routeReview(special), undefined);
  assert.equal(routeReview({ ...special, nonRegular: true }), "extra");
  const mapping = { ...task, kind: "mapping" as const, reason: "活跃作品尚未绑定可核实的 Bangumi 条目" };
  assert.equal(routeReview(mapping), undefined);
  assert.equal(routeReview({ ...mapping, work: "tidepost" }), "original");
  const pg = await startPostgres();
  context.after(pg.stop);
  await withDatabase(pg.url, async () => {
    await migrate();
    for (const minute of [0, 1, 2, 3]) {
      const now = later(minute).toISOString();
      const run = await localDiscovery.start("active", now);
      assert(run);
      const [job] = await localDiscovery.claim("active", run, now, "calendar", 1);
      const ready = { ...candidate, status: "pending" as const, reason: undefined, airedAt: start, sourceUrl: "https://example.test/1" };
      await localDiscovery.complete("active", run, job, { now, nextAt: later(minute + 1).toISOString(), tasks: [minute < 2 ? candidate : ready] });
      await localDiscovery.finish("active", run, now);
      const row = await localDiscovery.task("active", candidate.id);
      assert.equal(row?.autoLane, minute < 2 ? "tracking" : undefined);
      assert.equal(row?.version, minute < 2 ? 1 : 2);
      assert.equal((await pool.query("SELECT * FROM discovery.mail_events")).rows.length, minute < 2 ? 0 : 1);
    }
  });
});

test("Japanese releases leave old, special, unreleased and owned chapters alone", async () => {
  const { candidates } = await import("../src/server/editor/japan");
  const task: Task = { id: "episode:1:2", work: "show", title: "剧集", episode: 2, chapter: "episode-2",
    externalWorkId: "1", externalEpisodeId: "2", japanReady: true, japanDate: "2025-12-11",
    version: 1, updatedAt: start, status: "review", kind: "episode" };
  const next = { ...task, id: "episode:1:3", chapter: "episode-3", episode: 3 };
  assert.deepEqual(candidates([next, task]), [task]);
  assert.deepEqual(candidates([next, { ...task, assignee: alice }]), []);
  for (const change of [{ japanReady: false }, { historical: true }, { nonRegular: true }, { hasCatalogueCopy: true },
    { releaseRevision: 1 }, { automationError: "review" }]) assert.deepEqual(candidates([{ ...task, ...change }]), []);
  assert.equal(task.airedAt, undefined);
});

test("explicit recipient pins delivery and rejects other queued addresses", async context => {
  const { sendMail } = await import("../src/server/discovery/mail");
  const old = { ...process.env };
  context.after(() => { process.env = old; });
  Object.assign(process.env, { OPS_DISCOVERY_MAIL_ENABLED: "1", OPS_DISCOVERY_SINGLE_RECIPIENT: alice,
    OPS_DISCOVERY_MAIL_FROM: "ops@example.test", OPS_DISCOVERY_ORIGIN: "https://ops.test", OPS_DISCOVERY_RESEND_API_KEY: "fake" });
  const sends: string[][] = [];
  context.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    sends.push(JSON.parse(String(init.body)).to);
    return Response.json({ id: "test" });
  });
  const db = { mailReady: async () => true, mailWarning: async () => {}, beginDelivery: async () => {}, finishDelivery: async () => {},
    deliveries: async (_: string, recipients: string[]) => {
      assert.deepEqual(recipients,[alice]);
      return [alice,bob].map(recipient => ({ recipient, id: recipient, tasks: [{id:"task",title:"test"}], taskCount:1 }));
    } };
  await sendMail(db as unknown as typeof localDiscovery,start,new AbortController().signal);
  assert.deepEqual(sends,[[alice]]);
});
