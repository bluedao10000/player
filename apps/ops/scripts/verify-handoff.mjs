/**
 * Start Ops, the API and the reader on loopback with a fresh cluster.
 * Build Ops and @anime/web's reader-api first. Only external providers use fixtures.
 */
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import pg from "pg";
import { freePort, startPostgres } from "./postgres.ts";
import { launchBrowser } from "../src/server/browser.ts";
import { startLocalService } from "./journey-service.mjs";

const ops = process.cwd();
const player = resolve(ops, "../..");
const knowledge = join(player, "apps/api/content");
const embedded = process.argv.includes("--embedded");
const artifacts = join(ops, ".local/journeys", "ops-handoff-" + (embedded ? "embedded" : "http"));
await rm(artifacts, { recursive: true, force: true });
await mkdir(artifacts, { recursive: true });
const report = {
  schemaVersion: 1,
  journey: "discovery-to-publication-and-withdrawal",
  mode: embedded ? "embedded" : "http",
  status: "running",
  startedAt: new Date().toISOString(),
  boundary: {
    real: ["Ops production Next build", "Ops browser", "PostgreSQL", "Go reader/content APIs", "reader BFF"],
    fixtures: ["external schedule sources", "Access recipient directory", "email delivery"],
    notCovered: ["real model quality", "H5 browser rendering", "native iOS UI", "deployed infrastructure"],
  },
  checks: [],
};
async function checkpoint(name) {
  report.checks.push({ name, status: "passed" });
  await writeFile(join(artifacts, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
await writeFile(join(artifacts, "report.json"), JSON.stringify(report, null, 2) + "\n");
const root = await mkdtemp(join(tmpdir(), "folio-handoff-"));
const tools = { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: "C.UTF-8", NEXT_TELEMETRY_DISABLED: "1" };
const secret = () => randomBytes(32).toString("hex");
const creds = {
  KNOWLEDGE_DISCOVERY_TOKEN: secret(),
  KNOWLEDGE_EDITOR_TOKEN: secret(),
  CONTENT_ROLEPLAY_TOKEN: secret(),
};
const email = "operator@example.test",
  pass = secret(),
  cron = secret();
const auth = "Basic " + Buffer.from("ops:" + pass).toString("base64");
const services = [];
const serviceLogs = [];
let db, client, browser, context, page;
function safeDiagnostic(value) {
  let text = String(value).replace(/postgres(ql)?:\/\/[^\s"']+/gi, "[dsn]");
  for (const secret of [auth, pass, cron, ...Object.values(creds)]) text = text.replaceAll(secret, "[redacted]");
  return text;
}
const local = (port) => "http://127.0.0.1:" + port;
const work = "harbor-letter",
  chapter = "episode-12",
  title = "港湾来信",
  subject = "791721",
  externalEpisode = "861111";
const cnTime = new Date(Date.now() - 9 * 86400000).toISOString();
const sent = [];
let schedule = "confirmed";
const calls = new Set();
const fixture = createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const send = (data) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  };
  calls.add(u.pathname);
  if (u.pathname === "/calendar")
    return send([
      {
        weekday: { id: 1 },
        items: Array.from({ length: 21 }, (_, i) => ({
          id: i === 20 ? Number(subject) : 48100 + i,
          name: i === 20 ? title : "今日新作" + i,
          name_cn: i === 20 ? title : "今日新作" + i,
          type: 2,
          air_date: cnTime.slice(0, 10),
          collection: { doing: 20000 - i * 100 },
        })),
      },
    ]);
  if (u.pathname === "/v0/episodes") {
    const id = Number(u.searchParams.get("subject_id"));
    calls.add("subject:" + id);
    const data =
      id === Number(subject)
        ? [
            {
              id: Number(externalEpisode),
              subject_id: id,
              type: 0,
              ep: 12,
              sort: 12,
              airdate: cnTime.slice(0, 10),
              name: "那张明信片",
              name_cn: "那张明信片",
              desc: "新来的守塔人收到了来自旧码头的明信片。",
              duration: "00:24:00",
            },
          ]
        : [];
    return send({ total: data.length, data });
  }
  if (u.pathname === "/data.json")
    return send({
      siteMeta: { platform: { type: "onair", urlTemplate: "https://platform.example.test/{{id}}", regions: ["CN"] } },
      items: [
        {
          type: "tv",
          title,
          lang: "ja",
          begin: cnTime,
          sites: [
            { site: "bangumi", id: subject },
            {
              site: "platform",
              id: "season-abc",
              regions: ["CN"],
              episodes: schedule !== "missing"
                ? [
                    {
                      externalEpisodeId: externalEpisode,
                      episode: schedule === "conflict" ? 13 : 12,
                      status: "aired",
                      airedAt: cnTime,
                      url: "https://platform.example.test/episode/12",
                    },
                  ]
                : [],
            },
          ],
        },
      ],
    });
  if (u.pathname.includes("/access/groups/"))
    return send({
      success: true,
      result: {
        id: u.pathname.split("/").at(-1),
        include: [{ email: { email } }, { email: { email: email.toUpperCase() } }],
        require: [],
        exclude: [],
      },
    });
  if (u.pathname === "/emails") {
    let raw = "";
    for await (const piece of req) raw += piece;
    sent.push({ ...JSON.parse(raw), key: req.headers["idempotency-key"] });
    return send({ id: randomUUID() });
  }
  res.statusCode = 404;
  send({ error: "no fixture" });
});

async function start(command, args, env, probe, expectedStatus = 200) {
  const log = { service: basename(command), probe: new URL(probe).pathname, output: "" };
  serviceLogs.push(log);
  try {
    const service = await startLocalService({
      command, args, cwd: root, env: { ...tools, ...env }, probe, expectedStatus,
      onOutput: data => { log.output = (log.output + data).slice(-16_384); },
    });
    services.push(service.stop);
  } catch (error) {
    throw new Error(safeDiagnostic(error.message + ". " + log.output), { cause: error });
  }
}
function build(project, command) {
  const binary = join(root, command);
  execFileSync("go", ["-C", project, "build", "-o", binary, "./cmd/" + command], { stdio: "inherit" });
  return binary;
}
async function request(url, headers = {}, body, expected = 200) {
  const r = await fetch(url, {
    redirect: "manual",
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const raw = await r.text();
  assert.equal(r.status, expected, new URL(url).pathname + " " + r.status + " " + (r.ok ? "" : raw.slice(0, 320)));
  return raw && r.headers.get("content-type")?.includes("json") ? JSON.parse(raw) : raw;
}
try {
  const admin = build(join(knowledge, "admin"), "knowledge");
  const domestic = build(join(player, "apps/api"), "api");
  const bff = join(player, "apps/web/dist/reader-api/reader-api.js");
  const staged = join(root, "app");
  const next = join(staged, "server.js");
  await cp(join(ops, ".next/standalone"), staged, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => !basename(source).startsWith(".env"),
  });
  await cp(join(ops, ".next/static"), join(staged, ".next/static"), { recursive: true });
  db = await startPostgres();
  client = new pg.Client({ connectionString: db.url });
  await client.connect();
  const dsn = (name, user = "postgres") => {
    const url = new URL(db.url);
    url.pathname = "/" + name;
    url.username = user;
    return url.href;
  };
  for (const name of ["source", "domestic", "ops"]) await client.query("CREATE DATABASE " + name);
  await client.end();
  client = new pg.Client({ connectionString: dsn("source") });
  await client.connect();
  const archive = join(root, "archive");
  await mkdir(archive);
  execFileSync(admin, ["migrate"], {
    env: { ...tools, DATABASE_URL: dsn("source"), KNOWLEDGE_ARCHIVE_DIR: archive },
    stdio: "inherit",
  });
  await client.query("CREATE ROLE content_reader LOGIN PASSWORD '" + new URL(db.url).password + "'");
  await client.query("GRANT SELECT ON knowledge_content_publications,knowledge_content_pages TO content_reader");
  execFileSync(process.execPath, ["--import", "tsx", "scripts/migrate.ts"], {
    cwd: ops,
    env: { ...tools, DATABASE_URL: dsn("ops") },
    stdio: "inherit",
  });
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const fixtures = local(fixture.address().port);
  const adminURL = local(await freePort());
  const cn = local(await freePort());
  const feed = embedded ? cn : local(await freePort());
  const writerEnv = {
    ...creds, CONTENT_PUBLISH_DATABASE_URL: dsn("source"), KNOWLEDGE_OPS_LISTEN: new URL(adminURL).host,
  };
  const readerEnv = {
    CONTENT_DATABASE_URL: dsn("source", "content_reader"), CONTENT_ROLEPLAY_TOKEN: creds.CONTENT_ROLEPLAY_TOKEN,
  };
  if (!embedded) {
    await start(build(knowledge, "knowledge-ops"), [], writerEnv, adminURL + "/healthz");
    await start(build(knowledge, "knowledge-content"), [],
      { ...readerEnv, CONTENT_LISTEN: new URL(feed).host }, feed + "/healthz");
  }
  await start(
    domestic,
    [],
    {
      DATABASE_URL: dsn("domestic"),
      API_HOST: "127.0.0.1",
      API_PORT: new URL(cn).port,
      ...(embedded ? {
        ...readerEnv, ...writerEnv, FOLIO_CONTENT_READ_MODE: "embedded", FOLIO_CONTENT_WRITE_MODE: "embedded",
      } : {
        CONTENT_API_URL: feed, WEEKLY_CONTENT_API_URL: feed, ROLEPLAY_CONTENT_API_URL: feed,
        CONTENT_ROLEPLAY_TOKEN: creds.CONTENT_ROLEPLAY_TOKEN,
      }),
      KNOWLEDGE_ARCHIVE_DIR: join(root, "cn"),
    },
    cn + "/healthz",
  );
  const web = local(await freePort());
  await start(
    process.execPath,
    [bff],
    {
      NODE_ENV: "development",
      KNOWLEDGE_API_URL: cn,
      READER_API_PORT: new URL(web).port,
      SITE_URL: "https://reader.example.test",
      READER_PUBLIC_ORIGIN: "https://reader.example.test",
      IMAGE_PUBLIC_ORIGIN: "https://img.example.test",
    },
    web + "/healthz",
  );
  const site = local(await freePort());
  const env = {
    KNOWLEDGE_DISCOVERY_TOKEN: creds.KNOWLEDGE_DISCOVERY_TOKEN,
    KNOWLEDGE_EDITOR_TOKEN: creds.KNOWLEDGE_EDITOR_TOKEN,
    ...(embedded ? { FOLIO_OPS_READ_MODE: "api" } : { CONTENT_ROLEPLAY_TOKEN: creds.CONTENT_ROLEPLAY_TOKEN }),
    HOSTNAME: "127.0.0.1",
    PORT: new URL(site).port,
    OPS_APP_ROOT: ops,
    OPS_ORIGIN: site,
    OPS_ACCESS_TOKEN: pass,
    OPS_BASIC_EDITOR_EMAIL: email,
    CRON_SECRET: cron,
    CONTENT_API_URL: feed,
    PLAYER_ORIGIN: "https://reader.example.test",
    DATABASE_URL: dsn("ops"),
    KNOWLEDGE_OPS_URL: adminURL,
    OPS_DISCOVERY_MODE: "active",
    OPS_DISCOVERY_BANGUMI_URL: fixtures,
    OPS_DISCOVERY_BANGUMI_DATA_URL: fixtures + "/data.json",
    OPS_DISCOVERY_ORIGIN: site,
    OPS_DISCOVERY_ACCESS_API_URL: fixtures,
    OPS_DISCOVERY_ACCESS_ACCOUNT_ID: "a".repeat(32),
    OPS_DISCOVERY_ACCESS_GROUP_ID: randomUUID(),
    OPS_DISCOVERY_ACCESS_API_TOKEN: secret(),
    OPS_DISCOVERY_RESEND_API_KEY: secret(),
    OPS_DISCOVERY_MAIL_FROM: "ops@example.test",
    OPS_DISCOVERY_RESEND_URL: fixtures + "/emails",
  };
  const internal = (op, body, token) =>
    request(
      adminURL + "/internal/ops/" + op,
      { authorization: "Bearer " + token, "X-Folio-Ops-Email": email, "Idempotency-Key": randomUUID() },
      body,
    );
  const collector = (operation, body) => internal(operation, body, creds.KNOWLEDGE_DISCOVERY_TOKEN);
  const edit = (operation, body) => internal(operation, body, creds.KNOWLEDGE_EDITOR_TOKEN);
  await internal(
    "ingest",
    {
      source: "bangumi",
      scope: "calendar",
      records: [
        {
          external_work_id: subject,
          record_key: subject + ":work",
          source_url: "https://bgm.tv/subject/" + subject,
          region: "und",
          kind: "work",
          payload: { title, title_zh: title },
        },
      ],
    },
    creds.KNOWLEDGE_DISCOVERY_TOKEN,
  );
  await internal("bind", { work, externalWorkId: subject, title }, creds.KNOWLEDGE_EDITOR_TOKEN);
  for (const id of ["48100", "48101"]) {
    await collector("ingest", {
      source: "bangumi",
      scope: "calendar",
      records: [
        {
          external_work_id: id,
          record_key: id + ":work",
          source_url: "https://bgm.tv/subject/" + id,
          region: "und",
          kind: "work",
          payload: { title: "今日新作" + id },
        },
      ],
    });
    await edit("bind", { work: "show-" + id, externalWorkId: id, title: "今日新作" + id });
  }
  const olderTime = new Date(Date.now() - 16 * 86400000).toISOString();
  const old = { work, chapter: "episode-11" };
  const details = { external_work_id: subject, episode: 11, source_url: "https://bgm.tv/ep/861110" };
  await collector("ingest", {
    source: "bangumi",
    scope: "episodes:" + subject,
    records: [
      {
        ...details,
        record_key: "861110",
        region: "JP",
        kind: "episode",
        payload: { title: "前一封信", external_episode_id: "861110" },
      },
      {
        ...details,
        record_key: "861110:schedule:CN",
        region: "CN",
        kind: "schedule",
        payload: { status: "aired", aired_at: olderTime, external_episode_id: "861110" },
      },
    ],
  });
  const sample = await readFile(
    join(knowledge, "cmd/knowledge-content/testdata/weekly/harbor-frequency/episode-1.json"),
    "utf8",
  );
  const prior = JSON.parse(sample.replaceAll("harbor-frequency", work).replaceAll("episode-1", old.chapter));
  prior.episode = 11;
  prior.regions = { cn: olderTime };
  await edit("save", { ...old, draftRevision: 0, body: prior });
  await edit("publish", { ...old, draftRevision: 1, releaseRevision: 0 });
  await checkpoint("private-source-import-and-prior-release");
  console.info("PASS · private source import, editorial binding and prior release");
  const baseline = async () => (await client.query("SELECT count(*) FROM anime_follow_changes")).rows[0].count;
  const before = await baseline();
  const runJobs = async (mode, times) => {
    const code = [
      'import {runDiscovery,board} from "./src/server/discovery/index.ts";',
      'import {pool} from "./src/server/db/postgres.ts";',
      "for(const t of " + JSON.stringify(times) + ")await runDiscovery(new Date(t));",
      "console.log(JSON.stringify(await board()));await pool.end();",
    ].join("\n");
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", code],
      {
        cwd: ops,
        env: {
          ...tools,
          ...env,
          OPS_DISCOVERY_MODE: mode,
          OPS_DISCOVERY_MAIL_ENABLED: "1",
          CF_ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
          CF_ACCESS_AUD: "a".repeat(64),
          OPS_DISCOVERY_ORIGIN: "https://ops.example.test",
        },
        timeout: 90000,
      },
    );
    return JSON.parse(stdout.trim().split("\n").at(-1));
  };
  const shadow = await runJobs(
    "shadow",
    Array.from({ length: 29 }, (_, i) => Date.now() - (28 - i) * 21600000),
  );
  assert.equal(shadow.mode, "shadow");
  assert(shadow.tasks.some((t) => t.work === work && t.episode === 12));
  assert(shadow.tasks.some((t) => t.kind === "hot" && !["48100", "48101"].includes(t.externalWorkId)));
  for (const id of [subject, "48100", "48101"]) assert(calls.has("subject:" + id));
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/discovery-report.mjs"], {
    cwd: ops,
    timeout: 20000,
    env: {
      ...tools,
      OPS_DISCOVERY_MODE: "shadow",
      KNOWLEDGE_OPS_URL: adminURL,
      KNOWLEDGE_DISCOVERY_TOKEN: creds.KNOWLEDGE_DISCOVERY_TOKEN,
      DATABASE_URL: dsn("ops"),
      FOLIO_DISCOVERY_PUBLIC_ORIGIN: cn,
    },
  });
  const audit = JSON.parse(stdout);
  assert.equal(audit.ready, true);
  assert.equal(audit.coverage.mappedActive, 3);
  assert.equal(audit.publicFeed, "checked");
  assert.deepEqual(audit.works.find((row) => row.work === work).missing, [12]);
  assert.equal(await baseline(), before);
  assert.equal(sent.length, 0);
  await checkpoint("shadow-discovery-leaves-source-and-mail-unchanged");
  console.info("PASS · simulated week in shadow, three bound works + new hot candidate, no source writes or mail");
  // A typical schedule provides a season, not individual CN air times.
  schedule = "missing";
  await start(process.execPath, [next], env, site + "/api/discovery", 401);
  const headers = { authorization: auth, origin: site };
  const tick = () => request(site + "/api/internal/discovery/run", { authorization: "Bearer " + cron }, {});
  const board = () => request(site + "/api/discovery", headers);
  const task = async () => (await board()).tasks.find((t) => t.work === work && t.episode === 12);
  const action = async (name, extra = {}) => {
    const { id, version } = await task();
    return request(site + "/api/discovery", headers, { action: name, id, version, ...extra });
  };
  const latest = () => request(cn + "/api/v1/knowledge/latest-updates?region=cn");
  await request(site + "/api/internal/discovery/run", { authorization: auth }, {}, 401);
  await request(site + "/api/discovery", {}, undefined, 401);
  for (let i = 0; i < 5 && !(await task()); i++) await tick();
  const initial = await task();
  assert(initial, "No task for subject outside calendar top 20: " + JSON.stringify((await board()).warnings));
  assert.equal(initial.chapter, chapter);
  assert.equal(initial.status, "review");
  assert.equal(initial.autoLane, "tracking");
  assert.equal((await latest()).items[0].episode, 11);
  await tick();
  assert.equal((await board()).tasks.filter((t) => t.work === work && t.episode === 12).length, 1);
  assert.equal(sent.length, 0);
  const nextMorning =
    Date.parse(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) + "T09:00:00+08:00") + 86400000;
  // Missing domestic dates are silently tracked. A conflicting episode number
  // needs an editor to verify the evidence, so only this transition sends mail.
  schedule = "conflict";
  await runJobs("active", [nextMorning, nextMorning + 300000]);
  assert.equal((await task()).reason, "地区排期匹配存在冲突");
  assert.equal(sent.length, 1);
  assert(sent[0].text.includes(encodeURIComponent(initial.id)));
  for (const delivery of sent) {
    assert.deepEqual(delivery.to, [email]);
    assert(delivery.key);
  }
  await checkpoint("discovery-deduplicates-private-tasks-and-recipient-mail");
  console.info("PASS · cron with metrics disabled, deduplicated missing episode, unlisted chapter remains private");
  const landing = new URL(sent[0].text.match(/https:\/\/ops\.example\.test\/\?task=\S+/u)?.[0]);
  assert.equal(landing.searchParams.get("task"), initial.id);
  assert.deepEqual([...landing.searchParams.keys()], ["task"]);
  browser = await launchBrowser();
  context = await browser.newContext({
    viewport: { width: 1440, height: 930 },
    httpCredentials: { username: "ops", password: pass, origin: site },
  });
  await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
  page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === site ? route.continue() : route.abort(),
  );
  page.setDefaultTimeout(10000);
  const control = (id) => page.locator('[data-testid="discovery-' + id + '"]:visible').first();
  async function click(id, op = id) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === site + "/api/discovery" &&
          r.request().method() === "POST" &&
          r.request().postDataJSON().action === op,
      ),
      control(id).click(),
    ]);
    assert(response.ok(), id + ": " + (response.ok() ? "" : (await response.text()).slice(0, 200)));
    return response.json();
  }
  await page.goto(site + landing.pathname + landing.search);
  await control("claim").waitFor();
  assert(!(await task()).assignee);
  await click("claim");
  if (initial.status === "review") {
    const shanghai = new Date(Date.parse(cnTime) + 8 * 3600000).toISOString().slice(0, 19);
    await control("airtime").fill(shanghai);
    await control("evidence").fill("https://platform.example.test/episode/12");
    await click("confirm");
  }
  assert.equal((await task()).assignee, email);
  const opening = "信封还沾着海盐，你也来找寄信人吗？";
  const fields = {
    "reading-intro": "海雾中有一封迟到的信。",
    "reading-prose": "守塔人拆开一封沾着海盐的来信。\n\n信纸背面写着旧码头的名字。",
    "character-name": "闻汐",
    character: "wen-xi",
    "scene-label": "旧码头的信",
    "scene-prompt": "信上为什么写着旧码头？",
    "scene-opening": opening,
    "scene-situation": "她站在灯下，翻过一张写着地址的信纸。",
    "scene-disposition": "平静直率，问完一句话后总会等对方回答。",
    "scene-goal": "确认明信片来自哪里",
    "scene-hesitation": "怕弄脏对方的信。",
    "scene-evidence-label": "信纸上的海盐",
    "scene-evidence-url": "#paragraph-1",
  };
  for (const [id, text] of Object.entries(fields)) await control(id).fill(text);
  const saved = await click("save");
  assert.equal(saved.state.draftRevision, 1);
  await click("preview");
  await control("opening").waitFor();
  assert.equal(await control("opening").innerText(), opening);
  const publicBeforeRejection = await latest();
  const taskBeforeRejection = await task();
  await request(site + "/api/discovery", { origin: site }, {
    action: "publish", id: initial.id, version: taskBeforeRejection.version,
    draftRevision: saved.state.draftRevision, releaseRevision: 0, confirmed: true,
  }, 401);
  assert.deepEqual(await latest(), publicBeforeRejection, "Unauthenticated publication changed the public feed");
  assert.deepEqual(await task(), taskBeforeRejection, "Unauthenticated publication changed the editorial task");
  await checkpoint("unauthenticated-publication-is-rejected-without-writes");
  await control("publish").click();
  await control("publish-confirm").waitFor();
  assert.equal((await latest()).items[0].episode, 11);
  const published = await click("publish-confirm", "publish");
  assert.equal(published.state.releaseRevision, 1);
  await page.screenshot({ path: join(artifacts, "published.png"), fullPage: true });
  await checkpoint("editor-claims-previews-and-explicitly-publishes");
  console.info("PASS · authenticated email deep link, manual editing, private preview, explicit publication");
  async function verifyFronts(episode, revision) {
    const items = (await latest()).items;
    const row = items.find((t) => t.work === work);
    assert.equal(row?.episode, episode);
    assert.equal(row?.revision, revision);
    assert.equal(items.filter((t) => t.work === work).length, 1);
    const ios = await request(web + "/ios-data/v1/latest-updates");
    assert.equal(ios.items[0].chapter, row.chapter);
    assert.equal(ios.items[0].revision, row.revision);
    const home = await request(web + "/");
    assert(
      home.includes(row.href) && home.includes("latestRevision=" + revision),
      "Missing H5 hero or pinned revision",
    );
    for (const text of [JSON.stringify(items), JSON.stringify(ios), home]) {
      for (const privateValue of [email, fields["scene-goal"], initial.id, "platform.example.test"])
        assert(!text.includes(privateValue));
    }
    return row.availableAt;
  }
  const available = await verifyFronts(12, 1);
  assert(available);
  assert.equal((await request(cn + "/api/v1/knowledge/weekly-updates?region=cn")).items.length, 0);
  const promotion = await action("promotion");
  assert.equal(promotion.episode.chapterSlug, chapter);
  if (embedded) {
    const releases = await edit("today-releases", {});
    assert(releases.some(item => item.workSlug === work && item.chapterSlug === chapter));
    await request(cn + "/internal/ops/today-releases", {}, {}, 404);
    console.info("PASS · private release dates and roleplay use the unified API without legacy read credentials");
  }
  await checkpoint("published-revision-reaches-h5-html-and-ios-data-without-private-fields");
  // A second tab saved a new draft. Compare it, keep the local changes, and save again explicitly.
  const remote = structuredClone(saved.state.body);
  remote.scenes[0].opening = "要不要一起去旧码头？";
  assert.equal((await action("save", { draftRevision: 1, body: remote })).state.draftRevision, 2);
  const localOpening = opening + " 进来坐吧。";
  await control("scene-opening").fill(localOpening);
  const [stale] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url() === site + "/api/discovery" &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().action === "save",
    ),
    control("save").click(),
  ]);
  assert.equal(stale.status(), 409);
  await control("reload").click();
  const difference = await control("conflict").innerText();
  assert(difference.includes(localOpening) && difference.includes(remote.scenes[0].opening));
  await control("conflict-retain").click();
  assert.equal((await action("state")).state.draftRevision, 2);
  assert.equal(await control("scene-opening").inputValue(), localOpening);
  const correction = await click("save");
  assert.equal(correction.state.draftRevision, 3);
  await checkpoint("conflicting-edits-require-a-decision-and-preserve-local-text");
  console.info("PASS · conflicting edits require an explicit decision before the next revision");
  await click("preview");
  await control("publish").click();
  await click("publish-confirm", "publish");
  assert.equal(await verifyFronts(12, 2), available);
  await control("withdraw").click();
  await click("withdraw-confirm", "withdraw");
  await verifyFronts(11, 1);
  await runJobs("active", [nextMorning + 3600000]);
  assert.equal((await task()).status, "withdrawn");
  assert.equal(sent.filter((x) => x.text.includes(encodeURIComponent(initial.id))).length, 1);
  assert.deepEqual(pageErrors, [], "Ops browser reported uncaught errors");
  await page.screenshot({ path: join(artifacts, "withdrawn.png"), fullPage: true });
  await checkpoint("correction-preserves-order-and-withdrawal-restores-prior-release");
  report.status = "passed";
  console.info(
    "PASS · H5 and iOS delivery, cross-week promotion, correction preserves order, withdrawal restores previous episode",
  );
} catch (error) {
  report.status = "failed";
  report.error = safeDiagnostic(error?.stack ?? error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(artifacts, "failure.png"), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (context) {
    await context.tracing.stop({ path: join(artifacts, "trace.zip") }).catch((error) => {
      report.artifactWarning = safeDiagnostic(error);
    });
  }
  const cleanupErrors = [];
  for (const cleanup of [
    () => browser?.close(),
    ...services.reverse(),
    () => { fixture.closeAllConnections(); fixture.close(); },
    () => client?.end(),
    () => db?.stop(),
    () => rm(root, { recursive: true, force: true }),
  ]) {
    try { await cleanup(); }
    catch (error) { cleanupErrors.push(safeDiagnostic(error)); }
  }
  if (cleanupErrors.length) {
    report.status = "failed";
    report.cleanupErrors = cleanupErrors;
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(join(artifacts, "services.log"), serviceLogs.map(log =>
    "[" + log.service + " " + log.probe + "]\n" + safeDiagnostic(log.output)).join("\n"));
  await writeFile(join(artifacts, "report.json"), JSON.stringify(report, null, 2) + "\n");
  if (cleanupErrors.length && !report.error) throw new Error("Journey cleanup failed: " + cleanupErrors.join("; "));
}
