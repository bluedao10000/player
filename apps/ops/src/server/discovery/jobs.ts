import { z } from "zod";
import type { Board, InventoryWork } from "../../contracts/discovery";
import { ingest, knowledge, SourceError } from "./http";
import { mailEnabled, sendMail } from "./mail";
import type { Candidate, DiscoveryMode, DiscoveryStore, Job, JobOutput, Snapshot } from "./persistence";
import { fetchCalendar, fetchEpisodes, fetchRegions, hotCandidates, externalId, type CalendarWork, type RegionSnapshot } from "./sources";
import { persistence } from "./store";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const inventory = z.object({
  works: z.array(z.object({
    work: z.string().min(1).max(160),
    title: z.string().trim().min(1).transform((value) => value.replaceAll("\0", "").slice(0, 300)), active: z.boolean(),
    externalWorkId: z.string().max(100).nullish().transform((value) => value ?? undefined),
    updatedAt: z.string().nullish().transform((value) => value ?? undefined),
    episodes: z.array(z.object({
      episode: z.number().int().positive(), chapter: z.string().min(1).max(160), live: z.boolean(), withdrawn: z.boolean(),
      hasCatalogueCopy: z.boolean().optional(), revision: z.number().int().nonnegative(),
      airedAt: z.string().nullish().transform((value) => value ?? undefined),
    })).max(10_000).nullish().transform((value) => value ?? []),
  })).max(10_000),
});

export function discoveryMode(): Board["mode"] {
  const mode = process.env.OPS_DISCOVERY_MODE;
  return mode === "active" || mode === "shadow" ? mode : "off";
}

const at = (now: string, offset: number) => new Date(Date.parse(now) + offset).toISOString();
const fresh = <T>(snapshot: Snapshot | undefined, now: string, maxAge: number): T | undefined =>
  snapshot && Date.parse(now) >= Date.parse(snapshot.at) && Date.parse(now) - Date.parse(snapshot.at) <= maxAge
    ? snapshot.data as T : undefined;

function nextDaily(now: string): string {
  const shanghai = at(now, 8 * hour).slice(0, 10);
  const next = Date.parse(`${shanghai}T03:00:00+08:00`);
  return new Date(next + (next <= Date.parse(now) ? day : 0)).toISOString();
}

function targetWorks(works: InventoryWork[], fastCalendar: CalendarWork[], now: string) {
  const ids = new Map<string, number>();
  for (const work of works) {
    const id = work.externalWorkId;
    if (id && externalId.test(id)) ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const mapped: InventoryWork[] = [];
  const tasks: Candidate[] = [];
  const fast = new Set([...fastCalendar.map(({ id }) => id), ...(
    process.env.OPS_DISCOVERY_FOLLOW_SUBJECTS?.split(",").map((id) => id.trim()).filter((id) => externalId.test(id)) ?? [])]);
  for (const work of works) {
    const id = work.externalWorkId;
    if (id && ids.get(id) === 1) {
      mapped.push(work);
      const updated = Date.parse(work.updatedAt ?? "");
      if (work.active && (Number.isNaN(updated) || updated >= Date.parse(now) - 90 * day)) fast.add(id);
    } else if (work.active) {
      tasks.push({
        id: `mapping:${work.work}`, kind: "mapping", status: "review", work: work.work, title: work.title,
        reason: id && ids.has(id) ? "多个作品共用来源条目，请核对季度和对应作品" : "活跃作品尚未绑定可核实的 Bangumi 条目",
      });
    }
  }
  return { mapped, tasks, fast: [...fast] };
}

function errorCategory(error: unknown): string {
  if (error instanceof SourceError) {
    if (error.status === 429) return "来源限流，已安排重试";
    if (error.status >= 500) return "上游服务不可用，已安排重试";
    if (error.status !== 0) return "来源拒绝请求，已安排重试";
  }
  if (error instanceof z.ZodError) return "来源响应格式无效，已安排重试";
  return "采集或收录失败，已安排重试";
}

function retryAfter(error: unknown, now: string, job: Job): string {
  const backoff = Math.min(5 * minute * 2 ** Math.min(job.failures, 6), 3 * hour);
  if (!(error instanceof SourceError) || !error.retryAt) return at(now, backoff);
  const parsed = error.retryAt.startsWith("+")
    ? Date.parse(now) + Number(error.retryAt.slice(1)) * 1000 : Date.parse(error.retryAt);
  return at(now, Number.isFinite(parsed) ? Math.max(backoff, Math.min(24 * hour, parsed - Date.parse(now))) : backoff);
}

async function jobsInParallel<T>(items: T[], concurrency: number, signal: AbortSignal, run: (item: T) => Promise<void>) {
  // Wait for every in-flight operation before clearing the run lease.
  for (let offset = 0; offset < items.length && !signal.aborted; offset += concurrency) {
    const results = await Promise.allSettled(items.slice(offset, offset + concurrency).map(run));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }
}

async function collect(
  db: DiscoveryStore, mode: DiscoveryMode, run: string, job: Job, now: string,
  load: () => Promise<Omit<JobOutput, "now">>,
): Promise<boolean> {
  let output: Omit<JobOutput, "now">;
  try {
    output = await load();
  } catch (error) {
    await db.fail(mode, run, job, now, retryAfter(error, now, job), errorCategory(error));
    return false;
  }
  await db.complete(mode, run, job, { ...output, now });
  return true;
}

function batchSize() {
  const value = Number(process.env.OPS_DISCOVERY_MAX_WORKS_PER_RUN ?? 12);
  return Number.isInteger(value) && value > 0 && value <= 40 ? value : 12;
}

export async function runDiscovery(clock: Date = new Date()) {
  const mode = discoveryMode();
  const now = clock.toISOString();
  if (mode === "off") return { mode, works: 0, completed: 0, failures: 0, moreDue: false };
  const db = persistence();
  const run = await db.start(mode, now);
  if (!run) return { mode, busy: true, works: 0, completed: 0, failures: 0, moreDue: true };
  const signal = AbortSignal.timeout(55_000);
  let inventoryError: string | undefined;
  let totalWorks = 0;
  let completed = 0;
  let failures = 0;
  let moreDue = false;
  try {
    let works: InventoryWork[] | undefined;
    try {
      works = inventory.parse(await knowledge("inventory", {}, undefined, signal)).works;
    } catch {
      inventoryError = "内容目录读取失败，本轮未变更来源和待办";
    }
    if (works) {
      const old = await db.snapshots(mode, now);
      let calendar = fresh<CalendarWork[]>(old.calendar, now, 2 * day) ?? [];
      const oldRegions = old.regions?.data as RegionSnapshot | undefined;
      let regions = fresh<RegionSnapshot>(old.regions, now, 2 * hour);
      const target = targetWorks(works, calendar, now);
      const mapped = new Set(target.mapped.map(({ externalWorkId }) => externalWorkId!));
      const [calendarJob, regionsJob] = await Promise.all([
        db.claim(mode, run, now, "calendar", 1),
        db.claim(mode, run, now, "regions", 1),
      ]);
      await jobsInParallel([...calendarJob, ...regionsJob], 2, signal, async (job) => {
        const ok = await collect(db, mode, run, job, now, async () => {
          if (job.kind === "calendar") {
            const source = await fetchCalendar(signal);
            const { tasks, ranking } = hotCandidates(source.works, now, old.rankings, mapped);
            if (mode === "active") await ingest("bangumi", "calendar", source.records, signal);
            calendar = source.works;
            return { snapshot: source.works, tasks, ranking, nextAt: at(now, 6 * hour) };
          }
          const source = await fetchRegions(mapped, now, signal, oldRegions);
          if (mode === "active") await ingest("bangumi-data", "current", source.records, signal);
          regions = source.snapshot;
          return { snapshot: source.snapshot, tasks: [], nextAt: at(now, 30 * minute) };
        });
        if (ok) completed++;
        else failures++;
      });

      const refreshed = targetWorks(works, calendar, now);
      await db.seed(mode, run, now, refreshed.mapped, refreshed.fast, refreshed.tasks);
      totalWorks = refreshed.mapped.length;
      const dated = new Map(calendar.map((item) => [item.id, item]));
      const evidence = new Map((regions?.works ?? []).map((item) => [item.id, item]));
      const due = await db.claim(mode, run, now, "episodes", batchSize());
      await jobsInParallel(due, 3, signal, async (job) => {
        const ok = await collect(db, mode, run, job, now, async () => {
          const work = job.work!;
          const id = work.externalWorkId!;
          const result = await fetchEpisodes(work, dated.get(id), evidence.get(id), now, signal, !!regions);
          if (mode === "active") {
            await ingest("bangumi", job.key, result.records, signal);
            await ingest("bangumi-data", "current", result.domestic, signal);
          }
          const ascending = (numbers: number[]) => [...new Set(numbers)].sort((a, b) => a - b);
          const snapshot = {
            regularEpisodes: ascending(result.tasks.flatMap(({ episode }) => episode === undefined ? [] : [episode])),
            confirmedAiredEpisodes: ascending(result.domestic.flatMap(({ episode }) => episode == null ? [] : [episode])),
          };
          return {
            tasks: work.active ? result.tasks : [],
            snapshot,
            baseline: job.baseline,
            nextAt: job.fast ? at(now, 30 * minute) : nextDaily(now),
          };
        });
        if (ok) completed++;
        else failures++;
      });
    }
  } finally {
    const result = inventoryError ? await db.finish(mode, run, now, inventoryError) : await db.finish(mode, run, now);
    moreDue = result.moreDue;
  }
  if (mode === "active" && !signal.aborted && mailEnabled()) await sendMail(db, now, signal);
  return { mode, works: totalWorks, completed, failures: failures + Number(!!inventoryError), moreDue };
}
