import type { Channel, Episode, Pack } from "./ops-types";
export type Job = { variant: number; group: string } & (
  | { episode: Episode; channel: Channel; source?: never }
  | { source: Pack; episode?: never; channel?: never }
);
export type Report = {
  approved: boolean;
  score: number;
  why: string;
  checks: { facts: boolean; character: boolean; layout: boolean; safety: boolean };
};
export type Entry = {
  id: string;
  batchId: string;
  state: "queued" | "running" | "checking" | "passed" | "flagged" | "failed" | "cancelled";
  group: string;
  variant: number;
  title: string;
  episode: number;
  material?: string;
  report?: Report;
  issue?: string;
  sourceId?: string;
  rework: boolean;
};
export type Returned = { packId: string; reason: string; created: string };
export type Snapshot = { jobs: Entry[]; returns: Returned[] };
