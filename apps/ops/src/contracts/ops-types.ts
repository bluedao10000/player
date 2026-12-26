/** Folio Ops v2. JSON over HTTP, ISO 8601 instants, UUIDs as strings. */
export const providers = ["gemini", "openai"] as const;
export type Provider = typeof providers[number];
export const visualStyles = ["original", "scene", "free", "diagonal_split", "micro_expression", "contrast_comic", "clue_board"] as const;
export type VisualStyle = typeof visualStyles[number];
export const styleLabels: Record<VisualStyle, string> = {
  original: "原作还原", scene: "剧情定格", free: "自由创作",
  diagonal_split: "斜切分镜", micro_expression: "微表情特写", contrast_comic: "反差双格", clue_board: "线索海报",
};
export type PackStatus = "DRAFT" | "RETURNED" | "APPROVED" | "PUBLISHED" | "ARCHIVED";
export type Channel = "xiaohongshu" | "bilibili" | "community" | "tieba";
export type Mode = "morning" | "studio" | "gallery" | "insights";
export interface EpisodeRef { workSlug: string; chapterSlug: string }
export interface Episode extends EpisodeRef {
  workTitle: string; episode: number; characterSlug: string; characterName: string;
  sceneId: string; hook: string; question: string; airedAt?: string;
}
export interface Hooks extends Episode { highlights: string[]; conflicts: string[]; questions: string[] }
export interface Asset {
  id: string; packId: string; slot: "slide_1_meme" | "slide_2_chat" | "social_copy";
  channel: Channel; mediaUrl?: string; copyTitle?: string; copyBody?: string;
  promptUsed?: string;
}
export interface Funnel {
  clicks: number; guestTurn1Users: number; guestTurn2Users: number; guestTurn3Users?: number; claimedUsers?: number; registeredUsers: number;
}
export interface PackLink extends Funnel {
  channel: Channel; utmCampaign: string; utmContent: string; targetUrl: string;
  externalPostUrl?: string; syncedAt?: string;
}
export interface Pack extends EpisodeRef {
  id: string; title: string; workTitle: string; episode: number; characterSlug: string; characterName: string;
  selectedProvider: Provider; selectedModel: string; piSessionId: string; hookPrompt: string;
  status: PackStatus; version: number; createdAt: string; publishedAt?: string;
  assets: Asset[]; link: PackLink; visualStyle: VisualStyle;
}
export interface Brief {
  episodes: Episode[]; packs: Pack[]; demo: boolean; warning?: string; newReleases?: EpisodeRef[];
  models: Record<Provider, string>; imageModels: Record<Provider, string>;
}
export interface PackFilters {
  packIds?: string[]; workSlug?: string; status?: PackStatus; visualStyle?: VisualStyle;
  channel?: Channel; minRate?: number; search?: string;
}
export interface PackChange {
  packId: string; version: number; status: Exclude<PackStatus, "DRAFT" | "RETURNED">; externalPostUrl?: string;
}
export type Artifact = {kind:"pack"; pack: Pack}
  | {kind:"pack_action"; changes: PackChange[]}
  | {kind:"records"; packs: Pack[]} | {kind:"hooks"; hooks: Hooks}
  | {kind:"insights"; packs: Pack[]; recommendation: string};
export const layouts = { notes: "追番笔记", subtitle: "动画字幕", magazine: "杂志封面", clean: "纯净画面" } as const;
export type Layout = keyof typeof layouts;
export const usesBase = (style: VisualStyle) => ["original", "scene", "free"].includes(style);
export interface VisualReference { id: string; label: string; kind: "frame" | "costume" | "standard"; chapterSlug: string }
export interface ChatRequest {
  models?: import("./model-selection").ModelSelection;
  referenceIds?: string[]; layout?: Layout;
  sessionId?: string; provider: Provider; message: string; mode: Mode;
  episode?: Episode; packId?: string; channel?: Channel; selection?: string;
  /** Explicit /pack on an existing source with the same episode, character, hook and channel. */
  regenerate?: boolean; visualStyle?: VisualStyle;
}
export interface ChatMessage {role: "user"|"assistant"; text: string; artifacts?: Artifact[]}
export type OpsEvent =
  | {type:"session"; sessionId:string; provider:Provider; model:string; demo:boolean}
  | {type:"text_delta"; delta:string}
  | {type:"tool"; tool:ToolName; phase:"start"|"end"|"error"; label:string; detail?:string}
  | {type:"artifact"; artifact:Artifact}
  | {type:"error"; message:string}
  | {type:"done"};
export type Emit = (event: OpsEvent) => void;
export interface ToolInputs {
  folio_get_episode_hooks: EpisodeRef;
  generate_creative_meme: {prompt:string; aspectRatio:"3:4"; referenceImages?:string[]};
  edit_creative_meme: {assetId:string; editInstruction:string; referenceImages?:string[]};
  render_slide2_chat: EpisodeRef & {characterSlug:string; hookPrompt:string; title:string; copyBody:string; followUp?:string};
  manage_packs: {action:"query"|"preview"|"insights"; filters:PackFilters; status?:PackChange["status"]; externalPostUrl?:string};
}
export interface ToolOutputs {
  folio_get_episode_hooks: Hooks;
  generate_creative_meme: Asset;
  edit_creative_meme: Asset;
  render_slide2_chat: Pack;
  manage_packs: Artifact;
}
export type ToolName = keyof ToolInputs;
export interface MetricsUpdate extends Funnel {utmContent:string; syncedAt:string}
/** Server-only adapters. No DB client or Node-only imports in this file. */
export interface ObjectStore {
  put(id:string, png:Uint8Array):Promise<string>;
  get(id:string):Promise<Uint8Array>;
  remove(id:string):Promise<void>;
}
export interface OpsStore {
  list(filters?:PackFilters):Promise<Pack[]>;
  get(id:string):Promise<Pack | null>;
  saveDraft(pack:Pack):Promise<Pack>;
  update(changes:PackChange[]):Promise<Pack[]>;
  remove(packId:string, version:number):Promise<{id:string; objectIds:string[]}>;
  metrics(rows:MetricsUpdate[], ignoreStale?:boolean):Promise<void>;
  acquireSession(sessionId:string, resume:boolean):Promise<{entries:string; lease:string}>;
  finishSession(sessionId:string, lease:string, entries?:string):Promise<void>;
}
