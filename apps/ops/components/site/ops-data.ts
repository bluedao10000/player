import { z } from "zod";
import {
  providers, visualStyles,
  type Artifact, type Brief, type Channel, type Funnel, type Mode,
  type OpsEvent, type Pack, type PackChange, type PackStatus,
} from "@/src/contracts/ops-types";

const packStatuses = ["DRAFT", "RETURNED", "APPROVED", "PUBLISHED", "ARCHIVED"] as const;
const channelIds = ["xiaohongshu", "bilibili", "community", "tieba"] as const;
const toolNames = [
  "folio_get_episode_hooks", "generate_creative_meme", "edit_creative_meme",
  "render_slide2_chat", "manage_packs",
] as const;
const string = z.string();
const optionalString = string.optional();
const count = z.number().int().nonnegative();
const episodeRef = z.object({ workSlug: string, chapterSlug: string });
const episode = episodeRef.extend({
  workTitle: string, episode: count, characterSlug: string, characterName: string,
  sceneId: string, hook: string, question: string, airedAt: optionalString,
});
const asset = z.object({
  id: string, packId: string, slot: z.enum(["slide_1_meme", "slide_2_chat", "social_copy"]),
  channel: z.enum(channelIds), mediaUrl: optionalString, copyTitle: optionalString,
  copyBody: optionalString, promptUsed: optionalString,
});
const pack = episodeRef.extend({
  id: string, title: string, workTitle: string, episode: count, characterSlug: string, characterName: string,
  selectedProvider: z.enum(providers), selectedModel: string, piSessionId: string, hookPrompt: string,
  status: z.enum(packStatuses), version: count, createdAt: string, publishedAt: optionalString,
  assets: z.array(asset),
  link: z.object({
    clicks: count, guestTurn1Users: count, guestTurn2Users: count, guestTurn3Users: count.optional(), claimedUsers: count.optional(), registeredUsers: count,
    channel: z.enum(channelIds), utmCampaign: string, utmContent: string, targetUrl: string,
    externalPostUrl: optionalString, syncedAt: optionalString,
  }),
  visualStyle: z.enum(visualStyles),
}) satisfies z.ZodType<Pack>;
const packChange = z.object({
  packId: string, version: count, status: z.enum(["APPROVED", "PUBLISHED", "ARCHIVED"]), externalPostUrl: optionalString,
}) satisfies z.ZodType<PackChange>;
const artifact = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pack"), pack }),
  z.object({ kind: z.literal("pack_action"), changes: z.array(packChange) }),
  z.object({ kind: z.literal("records"), packs: z.array(pack) }),
  z.object({ kind: z.literal("hooks"), hooks: episode.extend({ highlights: z.array(string), conflicts: z.array(string), questions: z.array(string) }) }),
  z.object({ kind: z.literal("insights"), packs: z.array(pack), recommendation: string }),
]) satisfies z.ZodType<Artifact>;
export const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session"), sessionId: string, provider: z.enum(providers), model: string, demo: z.boolean() }),
  z.object({ type: z.literal("text_delta"), delta: string }),
  z.object({ type: z.literal("tool"), tool: z.enum(toolNames), phase: z.enum(["start", "end", "error"]), label: string, detail: optionalString }),
  z.object({ type: z.literal("artifact"), artifact }),
  z.object({ type: z.literal("error"), message: string }),
  z.object({ type: z.literal("done") }),
]) satisfies z.ZodType<OpsEvent>;
export const briefSchema = z.object({
  episodes: z.array(episode), newReleases: z.array(episodeRef).optional(), packs: z.array(pack), demo: z.boolean(), warning: optionalString,
  models: z.record(z.enum(providers), string), imageModels: z.record(z.enum(providers), string),
}) satisfies z.ZodType<Brief>;
export const packUpdatesSchema = z.object({ packs: z.array(pack) });
export const packDeleteResponseSchema = z.object({ deleted: z.string(), failedObjectIds: z.array(z.string()).default([]) });

export const modeLabels: Record<Mode, string> = {
  morning: "清晨简报", studio: "视觉创作室", gallery: "视觉画廊", insights: "试聊复盘",
};
export function galleryModelLabel(pack: Pack) {
  const id = pack.selectedModel.split(" + ").at(-1) ?? "";
  return id.split("/").at(-1)?.replace(/^gpt-image-/, "GPT-Image ") || "历史模型";
}

export const channelLabels: Record<Channel, string> = {
  xiaohongshu: "小红书", bilibili: "B站", community: "社群", tieba: "贴吧",
};
export const packLabels: Record<PackStatus, string> = {
  RETURNED: "已退回", DRAFT: "草稿", APPROVED: "已定稿", PUBLISHED: "已发布", ARCHIVED: "已归档",
};
export const packTones: Record<PackStatus, string> = {
  RETURNED: "orange", DRAFT: "neutral", APPROVED: "blue", PUBLISHED: "green", ARCHIVED: "neutral",
};

export const commands = [
  { token: "/pack", mode: "studio", label: "制作图文包" },
  { token: "/gallery", mode: "gallery", label: "查看或查询图文包" },
  { token: "/assets", mode: "gallery", label: "打开视觉画廊" },
  { token: "/funnel", mode: "insights", label: "复盘试聊漏斗" },
  { token: "/edit", mode: "studio", label: "改图或润色" },
  { token: "/publish", mode: "studio", label: "登记发布链接" },
] as const;

export function promptMode(message: string, mode: Mode): Mode {
  const token = message.trim().split(/\s+/, 1)[0];
  if (token === "/publish" && mode === "gallery") return "gallery";
  const command = commands.find((item) => item.token === token);
  if (command) return command.mode;
  // Only explicit shortcuts select a different tool set. Pi decides the intent of free text.
  return mode === "morning" ? "studio" : mode;
}

const numberFormat = new Intl.NumberFormat("zh-CN");
const rateFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const shanghaiDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", dateStyle: "short" });
const displayDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
});

export const formatNumber = (value: number) => numberFormat.format(value);
export const formatRate = (value: number, base: number) => base ? rateFormat.format(value / base) : "—";
export const formatDate = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? displayDate.format(time) : "—";
};

export function sameDayInShanghai(value: string, day: Date) {
  const time = Date.parse(value);
  return Number.isFinite(time) && shanghaiDate.format(time) === shanghaiDate.format(day);
}

export function summarize(packs: Pack[]) {
  const reported = packs.filter(({ link }) => link.syncedAt);
  const totals = reported.reduce<Funnel>((acc, { link }) => ({
    clicks: acc.clicks + link.clicks, guestTurn1Users: acc.guestTurn1Users + link.guestTurn1Users,
    guestTurn2Users: acc.guestTurn2Users + link.guestTurn2Users, registeredUsers: acc.registeredUsers + link.registeredUsers,
  }), { clicks: 0, guestTurn1Users: 0, guestTurn2Users: 0, registeredUsers: 0 });
  for (const key of ["guestTurn3Users", "claimedUsers"] as const) {
    if (reported.length && reported.every(({ link }) => link[key] !== undefined))
      totals[key] = reported.reduce((sum, { link }) => sum + (link[key] ?? 0), 0);
  }
  return { totals, reported: reported.length };
}

export function imageAssets(pack: Pack) {
  return [pack.assets.find(({ slot }) => slot === "slide_1_meme"), pack.assets.find(({ slot }) => slot === "slide_2_chat")] as const;
}

export function mediaPath(url?: string) {
  return url && /^\/api\/media\/[\da-f-]{36}$/i.test(url) ? url : undefined;
}

export function safeLink(value?: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!url.username && !url.password && (url.protocol === "https:" || (local && url.protocol === "http:"))) return url.href;
  } catch {
    return null;
  }
  return null;
}

export function packName(pack: Pack) {
  return `${pack.workTitle} · 第 ${pack.episode} 集`;
}

export function postLink(value?: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
