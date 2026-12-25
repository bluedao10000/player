import type { Brief, Episode } from "../contracts/ops-types";
import { todayReleases } from "./db/releases";
import { isDemo, publicError } from "./pi/config";
import { getHooks, weeklyEpisodes, type WeeklyCatalog } from "./pi/knowledge";

const cacheMs = 5 * 60_000;
type Catalog = WeeklyCatalog & Pick<Brief, "newReleases">;
let cached: { key: string; expires: number; pending: Promise<Catalog> } | undefined;

async function readCatalog(): Promise<Catalog> {
  const signal = AbortSignal.timeout(14_000);
  const [week, intake] = await Promise.allSettled([weeklyEpisodes(signal), todayReleases()]);
  const result: Catalog = week.status === "fulfilled" ? week.value : {
    episodes: [], works: [], warning: publicError(week.reason, "Folio 周更内容服务暂不可用"),
  };
  if (intake.status === "rejected") {
    return { ...result, warning: [result.warning, "今日入库记录暂不可用"].filter(Boolean).join(" · ") };
  }
  if (!intake.value) return result;
  // Release time and broadcast time are different. Backfilled episodes may be outside this week's schedule.
  const key = (item: Pick<Episode, "workSlug" | "chapterSlug">) => item.workSlug + "/" + item.chapterSlug;
  const episodes = new Map(result.episodes.map(episode => [key(episode), episode]));
  const missing = intake.value.filter(ref => !episodes.has(key(ref))).slice(0, 12);
  for (let i = 0; i < missing.length && !signal.aborted; i += 4) {
    const batch = await Promise.allSettled(missing.slice(i, i + 4).map(ref => getHooks(ref, signal)));
    for (const value of batch) {
      if (value.status !== "fulfilled") continue;
      const { highlights: _facts, questions: _questions, conflicts: _conflicts, ...episode } = value.value;
      if (episode.airedAt && Date.parse(episode.airedAt) <= Date.now()) episodes.set(key(episode), episode);
    }
  }
  const newReleases = intake.value.filter(ref => episodes.has(key(ref)));
  const works = new Map(result.works.map(work => [work.workSlug, work]));
  for (const { workSlug, workTitle } of episodes.values()) works.set(workSlug, { workSlug, workTitle });
  return { ...result, newReleases, episodes: [...episodes.values()], works: [...works.values()] };
}

export async function episodesForBrief(): Promise<Catalog> {
  if (isDemo()) return readCatalog();
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format();
  const key = [
    date, process.env.CONTENT_API_URL, process.env.FOLIO_OPS_READ_MODE,
    process.env.KNOWLEDGE_OPS_URL, Boolean(process.env.CONTENT_RELEASE_DATABASE_URL),
  ].join("|");
  if (!cached || cached.key !== key || cached.expires <= Date.now()) {
    const entry = { key, expires: Date.now() + cacheMs, pending: readCatalog() };
    cached = entry;
    entry.pending.then(data => {
      if (data.warning || !data.episodes.length) entry.expires = Date.now() + 30_000;
    }, () => { entry.expires = 0; });
  }
  return cached.pending;
}
