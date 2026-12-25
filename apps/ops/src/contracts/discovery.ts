export interface SourceRecord {
  record_key: string;
  external_work_id: string;
  season_year?: number | null;
  season?: string | null;
  episode?: number | null;
  region: string;
  kind: "work" | "popularity" | "schedule" | "episode";
  source_url: string;
  payload: Record<string, unknown>;
}
export interface InventoryWork {
  work: string;
  title: string;
  externalWorkId?: string;
  updatedAt?: string;
  active: boolean;
  episodes: {
    episode: number;
    chapter: string;
    hasCatalogueCopy?: boolean;
    live: boolean;
    withdrawn: boolean;
    revision: number;
    airedAt?: string;
  }[];
}
export interface Inventory {
  works: InventoryWork[];
}
export interface EditorialState {
  needsReading?: boolean;
  releasedDraftRevision?: number;
  draftRevision: number;
  releaseRevision: number;
  live: boolean;
  body?: Record<string, unknown> | null;
}
export interface Task {
  id: string;
  version: number;
  kind: "episode" | "hot" | "mapping";
  status: "pending" | "review" | "claimed" | "published" | "ignored" | "withdrawn";
  work?: string;
  title: string;
  externalWorkId?: string;
  chapter?: string;
  episode?: number;
  externalEpisodeId?: string;
  airedAt?: string;
  sourceUrl?: string;
  summary?: string;
  rank?: number;
  rankDelta?: number;
  reason?: string;
  japanDate?: string;
  japanReady?: boolean;
  automationFailures?: number;
  automationError?: string;
  nonRegular?: boolean;
  historical?: boolean;
  autoLane?: import("./triage").Lane;
  hasCatalogueCopy?: boolean;
  source?: "bangumi" | "bangumi-data";
  assignee?: string;
  releaseRevision?: number;
  updatedAt: string;
}
export interface Board {
  tasks: Task[];
  warnings: string[];
  mode: "off" | "active" | "shadow";
  lastSuccessAt?: string;
}
export interface TaskUpdate {
  id: string;
  version: number;
  actor: string;
  action: "claim" | "ignore" | "bind" | "confirm" | "publish" | "withdraw";
  work?: string;
  externalWorkId?: string;
  airedAt?: string;
  evidenceUrl?: string;
  releaseRevision?: number;
}
