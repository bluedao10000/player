import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { Client } from "pg";
import { migrate, pool } from "../src/server/db/postgres";
import { startPostgres } from "./postgres";

const exec = promisify(execFile);
const app = fileURLToPath(new URL("..", import.meta.url));

test("handoff compares mode-specific evidence without exposing sources or recipients", async (t) => {
  const pg = await startPostgres();
  const db = new Client({ connectionString: pg.url });
  t.after(async () => {
    await db.end();
    await pg.stop();
  });
  process.env.DATABASE_URL = pg.url;
  await migrate();
  await pool.end();
  await db.connect();

  const token = randomUUID();
  const accessId = randomUUID();
  const accessSecret = randomUUID();
  const secretError = "postgresql://private.invalid/operator@example.test";
  const aired = new Date(Date.now() - 3600_000).toISOString();
  const inventory = [
    { work: "one", active: true, externalWorkId: "101", title: secretError, episodes: [
      { episode: 9, chapter: "episode-9", live: false, revision: 0, hasCatalogueCopy: true },
      { episode: 12, chapter: "episode-12", live: true, revision: 4, airedAt: aired },
    ] },
    { work: "two", active: true, externalWorkId: "202", episodes: [] },
  ];
  let publicRevision = 4;
  let missingMapping = false;
  let accessAccepted = false;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/internal/ops/inventory" && req.method === "POST") {
      req.resume();
      accessAccepted = req.headers.authorization === "Bearer " + token
        && req.headers["cf-access-client-id"] === accessId && req.headers["cf-access-client-secret"] === accessSecret;
      if (!accessAccepted) res.statusCode = 403;
      res.end(JSON.stringify({ works: missingMapping
        ? [...inventory, { work: "missing", active: true, episodes: [] },
          { work: "collision", active: true, externalWorkId: "202", episodes: [] }] : inventory }));
      return;
    }
    if (req.url === "/api/v1/knowledge/latest-updates?region=cn" && req.method === "GET" && !req.headers.authorization) {
      res.end(JSON.stringify({ items: [{ work: "one", episode: 12, chapter: "episode-12", revision: publicRevision, href: secretError }] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: secretError }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const environment = {
    DATABASE_URL: pg.url, PATH: process.env.PATH, NODE_ENV: "test" as const,
    KNOWLEDGE_OPS_URL: origin, KNOWLEDGE_DISCOVERY_TOKEN: token,
    KNOWLEDGE_OPS_CF_CLIENT_ID: accessId, KNOWLEDGE_OPS_CF_CLIENT_SECRET: accessSecret,
    FOLIO_DISCOVERY_PUBLIC_ORIGIN: origin,
  };
  async function run(mode: string) {
    const result = await exec(process.execPath, ["--import", "tsx", "scripts/discovery-report.mjs"], {
      cwd: app, env: { ...environment, OPS_DISCOVERY_MODE: mode },
    }).then((response) => ({ ...response, code: 0 })).catch((response) => response);
    assert.equal(result.stderr, "");
    for (const privateValue of [pg.url, origin, token, accessId, accessSecret, secretError, "operator@example.test"]) {
      assert(!result.stdout.includes(privateValue));
    }
    return { code: result.code, report: JSON.parse(result.stdout) };
  }

  await db.query(`
    INSERT INTO discovery.runs(mode, last_success_at, baseline_at) VALUES
      ('shadow', now(), now()), ('active', now(), now());
    INSERT INTO discovery.jobs(mode, key, kind, fast, baseline, due_at, last_success_at, snapshot, work)
    VALUES
      ('shadow','calendar','calendar',true,false,now()+interval '6 hours',now(),'[]',NULL),
      ('shadow','regions','regions',true,false,now()+interval '30 minutes',now(),'{}',NULL),
      ('shadow','episodes:101','episodes',true,false,now()+interval '30 minutes',now(),
        '{"regularEpisodes":[9,10,11,12,13],"confirmedAiredEpisodes":[10,12]}','{"work":"one"}'),
      ('shadow','episodes:202','episodes',false,false,now()+interval '1 day',now(),
        '{"regularEpisodes":[],"confirmedAiredEpisodes":[]}','{"work":"two"}'),
      ('active','calendar','calendar',true,false,now()+interval '6 hours',now(),'[]',NULL),
      ('active','regions','regions',true,false,now()+interval '30 minutes',now()-interval '2 hours','{}',NULL),
      ('active','episodes:101','episodes',true,true,now(),NULL,NULL,'{"work":"one"}');
    INSERT INTO growth.packs(title, work_slug, work_title, chapter_slug, episode, character_slug, character_name,
                             selected_provider, selected_model, hook_prompt, pi_session_id, status, published_at)
    VALUES ('older promotion','one','One','episode-8',8,'role','Role','openai','fixture','text','s','ARCHIVED',now()),
           ('newer draft','one','One','episode-13',13,'role','Role','openai','fixture','text','s','DRAFT',NULL);
    INSERT INTO discovery.mail_batches(key,kind,ready_at) VALUES ('batch','initial',now());
    INSERT INTO discovery.mail_deliveries(id,batch_key,recipient,tasks,status,due_at)
      VALUES (gen_random_uuid(),'batch','operator@example.test','[]','sent',now());
  `);
  const tasks = [
    { status: "pending", episode: 10 }, { status: "review", episode: 11 }, { status: "claimed", episode: 8, airedAt: aired },
  ];
  for (const task of tasks) {
    await db.query("INSERT INTO discovery.tasks(mode,id,value,manual_cn) VALUES ('shadow',$1,$2,$3)", [
      String(task.episode), { kind: "episode", work: "one", externalWorkId: "101", sourceUrl: secretError, ...task }, task.status === "claimed",
    ]);
  }

  const shadow = await run("shadow");
  assert.equal(shadow.code, 0);
  assert(accessAccepted);
  assert.equal(shadow.report.ready, true);
  assert.equal(shadow.report.mail, null);
  const [one, two] = shadow.report.works;
  assert.deepEqual(one.latestCatalogue, { chapter: "episode-9", episode: 9 });
  assert.deepEqual(one.latestLive, { chapter: "episode-12", episode: 12, revision: 4 });
  assert.equal(one.externalLatest, 13);
  assert.deepEqual(one.missing, [8, 10]);
  assert.deepEqual(one.tasks, { pending: 1, review: 1, claimed: 1 });
  assert.equal(one.public.status, "verified");
  assert.equal(one.promoted.episode, 8);
  assert.equal(two.public.status, "not_listed");

  publicRevision = 3;
  const drift = await run("shadow");
  assert.equal(drift.code, 1);
  assert.deepEqual(drift.report.issues, ["public_revision_mismatch"]);
  assert.equal(drift.report.works[0].public.status, "mismatch");
  publicRevision = 4;

  missingMapping = true;
  await db.query("UPDATE discovery.jobs SET failures=2,last_error=$1 WHERE mode='active' AND key='regions'", [secretError]);
  const active = await run("active");
  assert.equal(active.code, 1);
  assert.deepEqual(active.report.coverage, { active: 4, mappedActive: 1, unmappedActive: 1, ambiguousActive: 2 });
  assert(active.report.sources.regions.issues.includes("stale"));
  assert(active.report.sources.regions.issues.includes("source_error"));
  assert.deepEqual(active.report.works.find(({ work }: { work: string }) => work === "one").source.issues,
    ["incomplete", "evidence_missing"]);
  assert.deepEqual(active.report.mail.statuses, { sent: 1 });
});
