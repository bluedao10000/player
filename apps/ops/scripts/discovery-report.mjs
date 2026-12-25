import { z } from "zod";
import { pool } from "../src/server/db/postgres.ts";
import { slug } from "../src/server/db/validation.ts";
import { child, endpoint, knowledge, requestJson } from "../src/server/discovery/http.ts";

const subject = /^[1-9]\d{0,9}$/u;
const number = z.number().int().positive();
const instant = z.iso.datetime({ offset: true });
const chapter = z.object({ chapter: slug, episode: number });
const publication = chapter.extend({ revision: number });
const inventory = z.object({ works: z.array(z.object({
  work: slug, active: z.boolean(), externalWorkId: z.string().nullish(),
  episodes: z.array(chapter.extend({
    live: z.boolean(), revision: z.number().int().nonnegative(),
    airedAt: instant.nullish(), hasCatalogueCopy: z.boolean().optional(),
  })),
})).max(10_000) }).refine(({ works }) => new Set(works.map(({ work }) => work)).size === works.length);
const publicFeed = z.object({ items: z.array(publication.extend({ work: slug })).max(12) })
  .refine(({ items }) => new Set(items.map(({ work }) => work)).size === items.length);
const episodesSnapshot = z.object({
  regularEpisodes: z.array(number), confirmedAiredEpisodes: z.array(number),
});

const minute = 60_000;
const asTime = (value) => value ? new Date(value).toISOString() : null;
const aired = (value, now) => value && instant.safeParse(value).success && Date.parse(value) <= now;
const byEpisode = (a, b) => b.episode - a.episode || a.chapter.localeCompare(b.chapter);

async function readDatabase(mode, works) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [run] } = await db.query(
      `SELECT last_success_at, baseline_at, inventory_failures, inventory_error IS NOT NULL AS inventory_error,
              mail_warning IS NOT NULL AS mail_warning
       FROM discovery.runs WHERE mode=$1`, [mode]);
    const { rows: jobs } = await db.query(
      `SELECT key, kind, fast, baseline, enabled, due_at, last_success_at, failures, last_error IS NOT NULL AS failed,
              snapshot IS NOT NULL AS has_snapshot, work->>'work' AS work,
              snapshot->'regularEpisodes' AS regular_episodes, snapshot->'confirmedAiredEpisodes' AS confirmed_episodes
       FROM discovery.jobs WHERE mode=$1 AND (enabled OR key=ANY($2::text[])) ORDER BY key`,
      [mode, works.filter(({ externalWorkId }) => subject.test(externalWorkId ?? "")).map(({ externalWorkId }) => "episodes:" + externalWorkId)]);
    const { rows: tasks } = await db.query(
      `SELECT value->>'work' AS work, value->>'externalWorkId' AS subject, value->>'status' AS status,
              value->'episode' AS episode, value->>'airedAt' AS aired_at, manual_cn
       FROM discovery.tasks WHERE mode=$1 AND value->>'kind'='episode' AND value->>'work'=ANY($2::text[])`,
      [mode, works.map(({ work }) => work)]);
    const { rows: packs } = await db.query(
      `SELECT DISTINCT ON (work_slug) work_slug AS work, chapter_slug AS chapter, episode, published_at
       FROM growth.packs WHERE published_at IS NOT NULL AND work_slug=ANY($1::text[])
       ORDER BY work_slug, episode DESC, published_at DESC, chapter_slug`, [works.map(({ work }) => work)]);
    const mail = mode === "active" ? (await db.query(
      "SELECT status, count(*)::int AS count FROM discovery.mail_deliveries GROUP BY status ORDER BY status")).rows : null;
    await db.query("COMMIT");
    return { run, jobs, tasks, packs, mail };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

function checkJob(job, now, hasEvidence, maxMinutes) {
  const issues = [];
  if (!job) return { lastSuccessAt: null, failures: 0, issues: ["job_missing"] };
  if (!job.enabled) issues.push("job_disabled");
  if (!job.last_success_at || job.kind === "episodes" && job.baseline) issues.push("incomplete");
  else if (job.last_success_at.getTime() > now || now - job.last_success_at.getTime() > maxMinutes * minute
    || now - job.due_at.getTime() > 30 * minute) issues.push("stale");
  if (job.failed || job.failures > 0) issues.push("source_error");
  if (!hasEvidence) issues.push("evidence_missing");
  return { lastSuccessAt: asTime(job.last_success_at), failures: job.failures, issues };
}

function summarize(mode, works, data, publicCheck) {
  const now = Date.now();
  const issues = [];
  const bySubject = new Map();
  const byJob = new Map(data.jobs.map((job) => [job.key, job]));
  const promoted = new Map(data.packs.map((pack) => [pack.work, {
    chapter: pack.chapter, episode: pack.episode, publishedAt: asTime(pack.published_at),
  }]));
  const publicRows = new Map((publicCheck.items ?? []).map((item) => [item.work, item]));
  const workTasks = Map.groupBy(data.tasks, ({ work }) => work);
  for (const { externalWorkId } of works) {
    if (subject.test(externalWorkId ?? "")) bySubject.set(externalWorkId, (bySubject.get(externalWorkId) ?? 0) + 1);
  }
  const coverage = { active: 0, mappedActive: 0, unmappedActive: 0, ambiguousActive: 0 };
  const expectedJobs = new Set();
  const rows = [];
  for (const work of works) {
    const owners = bySubject.get(work.externalWorkId) ?? 0;
    const mapping = owners === 1 ? "mapped" : owners > 1 ? "ambiguous" : "unmapped";
    if (!work.active && mapping === "unmapped") continue;
    if (work.active) {
      coverage.active++;
      coverage[mapping + "Active"]++;
    }
    const key = "episodes:" + work.externalWorkId;
    if (mapping === "mapped") expectedJobs.add(key);
    const job = mapping === "mapped" ? byJob.get(key) : undefined;
    const evidence = episodesSnapshot.safeParse({
      regularEpisodes: job?.regular_episodes, confirmedAiredEpisodes: job?.confirmed_episodes,
    });
    const source = mapping === "mapped" ? checkJob(job, now, evidence.success, job?.fast ? 60 : 1470) : null;
    if (source && job && job.work !== work.work) source.issues.push("mapping_changed");
    if (source?.issues.length) issues.push("episode_job_unready");
    const tasks = (workTasks.get(work.work) ?? []).filter((task) => task.subject === work.externalWorkId);
    const taskCounts = { pending: 0, review: 0, claimed: 0 };
    const domestic = new Set(evidence.data?.confirmedAiredEpisodes ?? []);
    for (const task of tasks) {
      if (Object.hasOwn(taskCounts, task.status)) taskCounts[task.status]++;
      if (task.manual_cn && number.safeParse(task.episode).success && aired(task.aired_at, now)) domestic.add(task.episode);
    }
    const order = work.episodes.toSorted(byEpisode);
    const latestCatalogue = order.find((episode) => episode.hasCatalogueCopy);
    const latestLive = order.find((episode) => episode.live && episode.revision > 0);
    const live = new Set(order.filter((episode) => episode.live && aired(episode.airedAt, now)).map(({ episode }) => episode));
    const visible = publicRows.get(work.work);
    const matched = visible && order.some((episode) => episode.live && aired(episode.airedAt, now)
      && episode.chapter === visible.chapter && episode.episode === visible.episode && episode.revision === visible.revision);
    if (visible && !matched) issues.push("public_revision_mismatch");
    publicRows.delete(work.work);
    rows.push({
      work: work.work, active: work.active, mapping,
      externalWorkId: owners ? work.externalWorkId : null,
      externalLatest: evidence.data?.regularEpisodes.reduce((max, episode) => Math.max(max, episode), 0) || null,
      latestCatalogue: latestCatalogue ? chapter.parse(latestCatalogue) : null,
      latestLive: latestLive ? publication.parse(latestLive) : null,
      missing: [...domestic].filter((episode) => !live.has(episode)).sort((a, b) => a - b),
      tasks: taskCounts, source, promoted: promoted.get(work.work) ?? null,
      public: visible ? { status: matched ? "verified" : "mismatch", ...publication.parse(visible) }
        : { status: publicCheck.status === "checked" ? "not_listed" : publicCheck.status },
    });
  }
  if (publicRows.size) issues.push("public_revision_mismatch");
  const calendar = byJob.get("calendar");
  const regions = byJob.get("regions");
  const sources = {
    calendar: checkJob(calendar, now, calendar?.has_snapshot, 390),
    regions: checkJob(regions, now, regions?.has_snapshot, 60),
  };
  if (!coverage.active || coverage.mappedActive !== coverage.active) issues.push("mapping_incomplete");
  if (data.jobs.some((job) => job.enabled && job.kind === "episodes" && !expectedJobs.has(job.key))) {
    issues.push("job_inventory_mismatch");
  }
  if (!data.run?.baseline_at || !data.run.last_success_at) issues.push("baseline_incomplete");
  if (data.run?.inventory_error || data.run?.inventory_failures) issues.push("inventory_error");
  if (sources.calendar.issues.length || sources.regions.issues.length) issues.push("source_jobs_unready");
  if (publicCheck.status === "unavailable") issues.push("public_feed_unavailable");
  return {
    mode, ready: issues.length === 0, issues: [...new Set(issues)], coverage, sources,
    lastSuccessAt: asTime(data.run?.last_success_at), baselineAt: asTime(data.run?.baseline_at),
    publicFeed: publicCheck.status, works: rows.sort((a, b) => a.work.localeCompare(b.work)),
    mail: data.mail && { warning: data.run?.mail_warning ?? false,
      statuses: Object.fromEntries(data.mail.map(({ status, count }) => [status, count])) },
  };
}

async function inspectPublic() {
  if (!process.env.FOLIO_DISCOVERY_PUBLIC_ORIGIN?.trim()) return { status: "not_checked" };
  try {
    const url = child(endpoint("FOLIO_DISCOVERY_PUBLIC_ORIGIN"), "/api/v1/knowledge/latest-updates");
    url.searchParams.set("region", "cn");
    const { items } = publicFeed.parse(await requestJson(url, { method: "GET" }, 128 * 1024));
    return { status: "checked", items };
  } catch {
    return { status: "unavailable" };
  }
}

function output(result, code) {
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = code;
}

async function main() {
  const mode = process.env.OPS_DISCOVERY_MODE;
  if (process.argv.length > 2 || !["shadow", "active"].includes(mode) || !process.env.DATABASE_URL?.trim()
    || !process.env.KNOWLEDGE_OPS_URL?.trim() || !process.env.KNOWLEDGE_DISCOVERY_TOKEN?.trim()) {
    return output({ ready: false, error: "请设置 DATABASE_URL、KNOWLEDGE_OPS_URL、KNOWLEDGE_DISCOVERY_TOKEN 和 OPS_DISCOVERY_MODE=shadow 或 active。" }, 2);
  }
  const directory = await knowledge("inventory", {}).then((value) => inventory.parse(value)).catch(() => null);
  if (!directory) return output({ mode, ready: false, error: "无法读取知识目录，请检查私有服务和采集身份。" }, 1);
  try {
    const [data, publicCheck] = await Promise.all([readDatabase(mode, directory.works), inspectPublic()]);
    const report = summarize(mode, directory.works, data, publicCheck);
    output(report, report.ready ? 0 : 1);
  } catch {
    output({ mode, ready: false, error: "无法读取 Ops 对账数据，请检查数据库连接、迁移和权限。" }, 1);
  } finally {
    await pool.end().catch(() => {});
  }
}

await main();
