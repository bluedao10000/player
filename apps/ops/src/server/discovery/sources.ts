import { z } from "zod";
import type { InventoryWork, SourceRecord } from "../../contracts/discovery";
import type { Candidate, Ranking } from "./persistence";
import { canonicalInstant, child, endpoint, https, requestJson, SourceError, userAgent } from "./http";

const subject = z.number().int().positive().max(2_147_483_647);
const optionalText = z.string().nullish();
const calendarSchema = z.array(z.object({
  weekday: z.object({ id: z.number().int().min(1).max(7) }),
  items: z.array(z.object({
    id: subject, type: z.number().int(), name: z.string().trim().min(1),
    name_cn: optionalText, air_date: optionalText,
    collection: z.object({ doing: z.number().int().nonnegative().nullish() }).nullish(),
  })).max(2000),
})).min(1).max(7);

const bgm = () => endpoint("OPS_DISCOVERY_BANGUMI_URL", "https://api.bgm.tv");
const bangumiData = () => endpoint("OPS_DISCOVERY_BANGUMI_DATA_URL",
  "https://cdn.jsdelivr.net/npm/bangumi-data@0.3/dist/data.json");
const mb = 1024 * 1024;
const clean = (value: string | undefined | null, limit: number) => value?.trim().replaceAll("\0", "").slice(0, limit) ?? "";
const workUrl = (id: string) => `https://bgm.tv/subject/${id}`;
const episodeUrl = (id: string) => `https://bgm.tv/ep/${id}`;
export const externalId = /^[1-9]\d{0,9}$/u;

function dateOnly(raw: string | undefined) {
  const parts = raw?.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/u);
  if (!parts) return undefined;
  const value = `${parts[1]}-${parts[2].padStart(2, "0")}-${parts[3].padStart(2, "0")}`;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? value : undefined;
}

function season(raw: string) {
  const month = Number(raw.slice(5, 7));
  const year = Number(raw.slice(0, 4));
  if (month < 1 || month > 12 || year < 1900 || year > 2200) return {};
  return { season_year: year, season: ["WINTER", "SPRING", "SUMMER", "FALL"][Math.floor((month - 1) / 3)] };
}

function base(workId: string, url = workUrl(workId)) {
  return { external_work_id: workId, region: "und", source_url: url };
}

export interface CalendarWork {
  id: string;
  title: string;
  originalTitle: string;
  date: string;
  watching?: number;
  weekdays: number[];
}

export async function fetchCalendar(signal: AbortSignal): Promise<{ works: CalendarWork[]; records: SourceRecord[] }> {
  const events = calendarSchema.parse(await requestJson(child(bgm(), "/calendar"), { headers: userAgent() }, 4 * mb, signal));
  const works = new Map<string, CalendarWork>();
  for (const day of events) {
    for (const item of day.items) {
      if (item.type !== 2) continue;
      const id = String(item.id);
      const originalTitle = clean(item.name, 300);
      const title = clean(item.name_cn, 300) || originalTitle;
      const date = clean(item.air_date, 32);
      const watching = item.collection?.doing ?? undefined;
      const old = works.get(id);
      if (old && (old.title !== title || old.date !== date || old.watching !== watching)) throw new SourceError(0);
      const weekdays = old ? [...new Set([...old.weekdays, day.weekday.id])].sort((a, b) => a - b) : [day.weekday.id];
      works.set(id, { id, title, originalTitle, date, watching, weekdays });
    }
  }
  if (!works.size) throw new SourceError(0);
  const records: SourceRecord[] = [];
  for (const work of works.values()) {
    const detail = { ...base(work.id), ...season(work.date) };
    const date = dateOnly(work.date);
    records.push(
      { ...detail, record_key: `${work.id}:work`, kind: "work",
        payload: { title: work.originalTitle, title_zh: work.title, first_air_date: date, source_air_date: work.date } },
      { ...detail, record_key: `${work.id}:doing`, kind: "popularity", payload: { watching: work.watching ?? null } },
      { ...detail, record_key: `${work.id}:weekly`, kind: "schedule", payload: { weekdays: work.weekdays } },
    );
  }
  return { works: [...works.values()], records };
}

export function hotCandidates(
  works: CalendarWork[], now: string, history: Ranking[], mapped: Set<string>,
): { ranking?: Ranking; tasks: Candidate[] } {
  const ranked = works.filter((work) => work.watching !== undefined)
    .sort((a, b) => b.watching! - a.watching! || Number(a.id) - Number(b.id));
  if (ranked.length !== works.length) return { tasks: [] };
  const ranking: Ranking = { at: now, items: ranked.map((work, index) => ({ id: work.id, rank: index + 1 })) };
  const position = history.map((sample) => new Map(sample.items.map((item) => [item.id, item.rank])));
  const recent = history[0] && Date.parse(now) - Date.parse(history[0].at) <= 12 * 60 * 60_000;
  const tasks: Candidate[] = [];
  for (const [index, work] of ranked.slice(0, 30).entries()) {
    const rank = index + 1;
    if (mapped.has(work.id)) continue;
    const prior = position[0]?.get(work.id);
    const rise = Math.max(0, ...position.flatMap((sample) => {
      const old = sample.get(work.id);
      return old === undefined ? [] : [old - rank];
    }));
    const consecutive = recent && rank <= 20 && prior !== undefined && prior <= 20;
    if (!consecutive && rise < 10) continue;
    tasks.push({ id: `hot:${work.id}`, kind: "hot", status: "pending", title: work.title, externalWorkId: work.id,
      source: "bangumi", sourceUrl: workUrl(work.id), rank, rankDelta: rise >= 10 ? rise : (prior ?? rank) - rank,
      reason: consecutive ? "连续两次进入日历热度前 20" : "24 小时内上升至少 10 名并进入前 30",
    });
  }
  return { ranking, tasks };
}

const regionEpisode = z.object({
  externalEpisodeId: z.union([z.string().regex(externalId), subject.transform(String)]),
  episode: z.number().int().positive().max(10_000),
  status: z.enum(["aired", "scheduled", "delayed", "cancelled", "canceled"]),
  airedAt: z.string().max(100).optional(),
  url: z.string().max(2000).optional(),
});
const siteMetadata = z.object({ type: optionalText, urlTemplate: optionalText, regions: z.array(z.string()).nullish() });
const siteSchema = z.object({
  site: z.string(), id: optionalText, url: optionalText, begin: optionalText, end: optionalText,
  broadcast: optionalText, comment: optionalText, regions: z.array(z.string()).nullish(),
  episodes: z.array(z.unknown()).max(3000).optional(),
});
const dataset = z.object({
  siteMeta: z.record(z.string(), siteMetadata),
  items: z.array(z.object({
    title: z.string(), type: z.string(), lang: optionalText, begin: optionalText,
    sites: z.array(siteSchema),
  })).min(1).max(40_000),
});

interface RegionalEpisode {
  key: string;
  externalEpisodeId: string;
  episode: number;
  status: z.infer<typeof regionEpisode>["status"];
  airedAt?: string;
  url?: string;
}
export interface RegionWork {
  id: string;
  hasCN: boolean;
  episodes: RegionalEpisode[];
  ambiguous?: boolean;
}

export interface RegionSnapshot {
  works: RegionWork[];
  etag?: string;
  scope: string;
}

export async function fetchRegions(
  known: Set<string>, now: string, signal: AbortSignal, previous?: RegionSnapshot,
): Promise<{ snapshot: RegionSnapshot; records: SourceRecord[] }> {
  const address = bangumiData();
  const scope = JSON.stringify([address.href, new Date(Date.parse(now) + 8 * 3_600_000).toISOString().slice(0, 10), [...known].sort()]);
  const headers = new Headers(userAgent());
  if (previous?.scope === scope && previous.etag) headers.set("if-none-match", previous.etag);
  let etag: string | undefined;
  let raw: unknown;
  try {
    raw = await requestJson(address, { headers }, 16 * mb, signal, 12_000, (response) => {
      const tag = response.get("etag");
      if (tag && tag.length <= 255) etag = tag;
    });
  } catch (error) {
    if (previous && headers.has("if-none-match") && error instanceof SourceError && error.status === 304) {
      return { snapshot: previous, records: [] };
    }
    throw error;
  }
  const response = dataset.parse(raw);
  if (!Object.keys(response.siteMeta).length) throw new SourceError(0);
  const records = new Map<string, SourceRecord>();
  const collected = new Map<string, RegionWork>();
  const regions = new Set(["CN", "HK", "TW", "JP", "WORLDWIDE"]);
  const seasonNow = season(new Date(Date.parse(now) + 9 * 3_600_000).toISOString());
  const subjectNames = new Map<string, string>();
  for (const work of response.items) {
    if (work.type !== "tv" && work.type !== "web") continue;
    const ids = new Set(work.sites.filter((site) => site.site === "bangumi" && site.id && externalId.test(site.id))
      .map((site) => site.id!));
    if (ids.size !== 1) {
      for (const id of ids) if (known.has(id)) collected.set(id, { id, hasCN: false, episodes: [], ambiguous: true });
      continue;
    }
    const id = ids.values().next().value!;
    const workSeason = season(work.begin ?? "");
    if (!known.has(id) && (workSeason.season_year === undefined ||
      workSeason.season_year !== seasonNow.season_year || workSeason.season !== seasonNow.season)) continue;
    const output = collected.get(id) ?? { id, hasCN: false, episodes: [] };
    const name = clean(work.title, 300);
    const observed = subjectNames.get(id);
    if (observed !== undefined && observed !== name) output.ambiguous = true;
    subjectNames.set(id, name);
    for (const site of work.sites) {
      const meta = response.siteMeta[site.site];
      if (meta?.type !== "onair") continue;
      const url = https(clean(site.url || (site.id && meta.urlTemplate?.replaceAll("{{id}}", site.id)), 2000));
      if (!url) continue;
      const language = clean(work.lang, 24);
      const scheduledRegions = site.regions ?? meta.regions ?? [];
      const actualRegions = scheduledRegions.length ? [...new Set(scheduledRegions.map((value) => value.toUpperCase()))] : ["WORLDWIDE"];
      const platformId = clean(site.id, 160) || new URL(url).hostname;
      for (const region of actualRegions) {
        if (!regions.has(region)) continue;
        const key = [id, site.site, platformId, language, region].join("|");
        if (key.length > 250) continue;
        const schedule = {
          title: name, language, platform: site.site, begin: clean(site.begin, 120), end: clean(site.end, 120),
          broadcast: clean(site.broadcast, 240), comment: clean(site.comment, 400),
        };
        const old = records.get(key);
        const schedules = (old?.payload.schedules ?? []) as typeof schedule[];
        if (!schedules.some((item) => JSON.stringify(item) === JSON.stringify(schedule))) schedules.push(schedule);
        records.set(key, { ...base(id, url), ...workSeason, region: region === "WORLDWIDE" ? "worldwide" : region,
          record_key: key, kind: "schedule", payload: { schedules, dataset: "https://github.com/bangumi-data/bangumi-data" } });
        if (region !== "CN") continue;
        output.hasCN = true;
        for (const raw of site.episodes ?? []) {
          const item = regionEpisode.safeParse(raw);
          if (!item.success) continue;
          const episode = item.data;
          const airing = episode.airedAt && canonicalInstant(episode.airedAt) || undefined;
          const evidence = episode.url && https(episode.url) || undefined;
          output.episodes.push({ ...episode, key: clean(site.site + "|" + platformId, 150), airedAt: airing, url: evidence });
        }
      }
    }
    collected.set(id, output);
  }
  return { snapshot: { works: [...collected.values()], scope, etag }, records: [...records.values()] };
}

const episodeSchema = z.object({
  id: subject, type: z.number().int().nonnegative(), subject_id: subject.optional(),
  ep: z.number().finite().optional(), sort: z.number().finite().optional(),
  name: optionalText, name_cn: optionalText, airdate: optionalText, desc: optionalText, duration: optionalText,
  status: optionalText,
});
const pageSchema = z.object({ total: z.number().int().min(0).max(3000), data: z.array(episodeSchema).max(100) });
type Episode = z.infer<typeof episodeSchema>;

async function listEpisodes(id: string, signal: AbortSignal): Promise<Episode[]> {
  const episodes: Episode[] = [];
  const seen = new Set<number>();
  let total: number | undefined;
  for (let index = 0; index < 40; index++) {
    const address = child(bgm(), "/v0/episodes");
    address.search = new URLSearchParams({ subject_id: id, limit: "100", offset: String(episodes.length) }).toString();
    const page = pageSchema.parse(await requestJson(address, { headers: userAgent() }, 4 * mb, signal));
    if (total !== undefined && page.total !== total || episodes.length + page.data.length > page.total ||
      !page.data.length && episodes.length < page.total) throw new SourceError(0);
    total = page.total;
    for (const item of page.data) {
      if (seen.has(item.id) || item.subject_id && String(item.subject_id) !== id) throw new SourceError(0);
      seen.add(item.id);
      episodes.push(item);
    }
    if (episodes.length === total) return episodes;
  }
  throw new SourceError(0);
}

export async function verifiedWork(id: string): Promise<SourceRecord> {
  const schema = z.object({ id: subject, type: z.literal(2), name: z.string().trim().min(1), name_cn: optionalText, date: optionalText });
  const response = schema.safeParse(await requestJson(child(bgm(), `/v0/subjects/${id}`), { headers: userAgent() }, 4 * mb));
  if (!response.success || String(response.data.id) !== id) throw new SourceError(0);
  const info = response.data;
  return { ...base(id), ...season(info.date ?? ""), record_key: `${id}:work`, kind: "work",
    payload: { title: clean(info.name, 300), title_zh: clean(info.name_cn, 300), first_air_date: dateOnly(info.date ?? undefined) } };
}

function regularNumber(item: Episode) {
  return item.type === 0 && Number.isInteger(item.ep) && item.ep! > 0 && item.ep! <= 10_000 ? item.ep : undefined;
}

export function domesticRecord(
  workId: string, episodeId: string, episode: number, airedAt: string, evidence: string, key = "CN",
): SourceRecord {
  return { ...base(workId, evidence), record_key: `${episodeId}:schedule:${key}`, region: "CN", episode, kind: "schedule",
    payload: { status: "aired", aired_at: airedAt, external_episode_id: episodeId,
      air_date: new Date(Date.parse(airedAt) + 8 * 3_600_000).toISOString().slice(0, 10) } };
}

export async function fetchEpisodes(
  work: InventoryWork, calendar: CalendarWork | undefined, regions: RegionWork | undefined, now: string, signal: AbortSignal,
  regionalChecked: boolean,
): Promise<{ records: SourceRecord[]; domestic: SourceRecord[]; tasks: Candidate[] }> {
  const id = work.externalWorkId!;
  const episodes = await listEpisodes(id, signal);
  const records: SourceRecord[] = [];
  const domestic: SourceRecord[] = [];
  const tasks: Candidate[] = [];
  const matches = new Map<number, number>();
  for (const item of episodes) {
    const number = regularNumber(item);
    if (number) matches.set(number, (matches.get(number) ?? 0) + 1);
  }
  const catalogue = new Map<number, InventoryWork["episodes"][number]>();
  const ambiguous = new Set<number>();
  for (const item of work.episodes) {
    const existing = catalogue.get(item.episode);
    if (existing && existing.chapter !== item.chapter) ambiguous.add(item.episode);
    if (!existing || !existing.live && item.live) catalogue.set(item.episode, item);
  }
  const today = new Date(Date.parse(now) + 9 * 3_600_000).toISOString().slice(0, 10);
  for (const item of episodes) {
    const episodeId = String(item.id);
    const url = episodeUrl(episodeId);
    const number = regularNumber(item);
    const jpDate = dateOnly(item.airdate ?? undefined);
    const summary = clean(item.desc, 2200);
    const bgmStatus = clean(item.status, 40).toLowerCase();
    const nonRegular = item.type > 0 || /(?:总集篇|總集篇|総集編|recap)/iu.test(`${item.name ?? ""} ${item.name_cn ?? ""}`);
    const special = !number || nonRegular;
    const duplicate = !!number && ((matches.get(number) ?? 0) > 1 || ambiguous.has(number));
    const delayed = ["delayed", "postponed", "cancelled", "canceled"].includes(bgmStatus);
    const matched = regions?.episodes.filter((entry) => entry.externalEpisodeId === episodeId) ?? [];
    const wrongEpisode = matched.some((entry) => entry.episode !== number);
    const exact = matched.filter((entry) => entry.episode === number);
    const confirmed = exact.filter((entry) => entry.status === "aired" && entry.airedAt && entry.url && entry.airedAt <= now);
    const timings = new Set(confirmed.map((entry) => entry.airedAt));
    const compatible = timings.size === 1 && exact.every((entry) => entry.status === "aired" && entry.airedAt &&
      timings.has(entry.airedAt) && entry.url);
    const conflict = !!regions?.ambiguous || wrongEpisode || exact.length > 0 && !compatible && confirmed.length > 0;
    const postponed = delayed || exact.some((entry) => ["delayed", "cancelled", "canceled"].includes(entry.status));
    const proof = !special && !duplicate && !conflict && !postponed && compatible ? confirmed[0] : undefined;

    if (number) {
      const context = { ...base(id, url), ...(calendar ? season(calendar.date) : {}), episode: number };
      records.push(
        { ...context, record_key: `${episodeId}:episode`, kind: "episode", payload: {
          title: clean(item.name, 300), title_zh: clean(item.name_cn, 300), summary, duration: clean(item.duration, 80),
          source_episode_number: item.ep, source_sort: item.sort,
        } },
        { ...context, record_key: `${episodeId}:schedule`, kind: "schedule", payload: {
          regular: !special && !duplicate && !delayed, air_date: jpDate, source_air_date: clean(item.airdate, 40),
          status: delayed ? "delayed" : !jpDate ? "undated" : jpDate < today ? "date_passed" : jpDate === today ? "today" : "scheduled",
          precision: jpDate ? "date" : "unknown",
        } },
      );
    }
    if (proof && number) domestic.push(domesticRecord(id, episodeId, number, proof.airedAt!, proof.url!));
    const local = number !== undefined && !special && !duplicate && !regions?.ambiguous ? catalogue.get(number) : undefined;
    const existingOnly = !local?.live && !local?.withdrawn && !proof && !postponed && !conflict && !duplicate && (!jpDate || jpDate > today);
    const reviewReason = local?.live || local?.withdrawn ? undefined : special ? "特别篇、总集篇或集号不明确"
      : duplicate ? "来源中同一作品有重复集号"
      : postponed ? "来源显示延期或取消，需重新核对"
      : conflict ? "地区排期匹配存在冲突"
      : proof ? undefined : jpDate && jpDate > today ? "最新来源显示本集尚未播出" : regions?.hasCN ? "有国内平台排期，尚缺本集已播凭据" : "暂缺国内分集播出凭据";
    tasks.push({
      id: `episode:${id}:${episodeId}`, kind: "episode", status: local?.live ? "published" : local?.withdrawn ? "withdrawn" : proof ? "pending" : "review",
      work: work.work, title: work.title, externalWorkId: id, externalEpisodeId: episodeId,
      episode: special || duplicate ? undefined : number,
      chapter: special || duplicate || !number ? undefined : local?.chapter ?? `episode-${number}`,
      source: proof ? "bangumi-data" : "bangumi", sourceUrl: proof?.url ?? url, summary,
      airedAt: local?.airedAt ?? proof?.airedAt, releaseRevision: local?.revision || undefined,
      hasCatalogueCopy: local?.hasCatalogueCopy,
      japanDate: jpDate,
      japanReady: !!jpDate && jpDate < today && !special && !duplicate && !delayed && !regions?.ambiguous && !local?.hasCatalogueCopy && !local?.withdrawn && !local?.live || undefined,
      nonRegular: nonRegular || undefined,
      historical: jpDate && Date.parse(today) - Date.parse(jpDate) > 365 * 86400000 || undefined,
      reason: reviewReason, existingOnly, preserveDomestic: !regionalChecked && !postponed && !conflict && !special && !duplicate,
    });
  }
  return { records, domestic, tasks };
}
