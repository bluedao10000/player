import { z } from "zod";
import type { Board, InventoryWork, Task, TaskUpdate } from "../../contracts/discovery";

export type DiscoveryMode = Exclude<Board["mode"], "off">;
export type JobKind = "calendar" | "regions" | "episodes";
export type Candidate = Omit<Task, "version" | "updatedAt"> & {
  existingOnly?: boolean;
  preserveDomestic?: boolean;
};
export interface Job {
  key: string;
  kind: JobKind;
  lease: string;
  failures: number;
  lastSuccessAt?: string;
  work?: InventoryWork;
  fast: boolean;
  baseline: boolean;
}
export interface Ranking {
  at: string;
  items: { id: string; rank: number }[];
}
export interface Snapshot<T = unknown> {
  at: string;
  data: T;
}
export interface JobOutput {
  now: string;
  nextAt: string;
  tasks: Candidate[];
  snapshot?: unknown;
  ranking?: Ranking;
  baseline?: boolean;
}
export interface Delivery {
  id: string;
  recipient: string;
  kind: "episode" | "hot" | "initial";
  tasks: Pick<Task, "id" | "title" | "episode" | "status">[];
  taskCount: number;
  failures: number;
  lease: string;
  payload?: MailPayload;
  firstAttemptAt?: string;
  providerId?: string;
}
export interface MailPayload {
  from: string;
  to: string[];
  subject: string;
  text: string;
}
export type OperatorAction = Omit<TaskUpdate, "action"> & {
  action: TaskUpdate["action"];
  key: string;
};

export interface DiscoveryStore {
  start(mode: DiscoveryMode, now: string): Promise<string | null>;
  seed(mode: DiscoveryMode, run: string, now: string, works: InventoryWork[], fast: string[], tasks: Candidate[]): Promise<void>;
  claim(mode: DiscoveryMode, run: string, now: string, kind: JobKind, limit: number): Promise<Job[]>;
  snapshots(mode: DiscoveryMode, now: string): Promise<{ calendar?: Snapshot; regions?: Snapshot; rankings: Ranking[] }>;
  complete(mode: DiscoveryMode, run: string, job: Job, output: JobOutput): Promise<void>;
  fail(mode: DiscoveryMode, run: string, job: Job, now: string, nextAt: string, reason: string): Promise<void>;
  finish(mode: DiscoveryMode, run: string, now: string, inventoryError?: string): Promise<{ moreDue: boolean }>;
  board(mode: DiscoveryMode): Promise<Board>;
  task(mode: DiscoveryMode, id: string): Promise<Task | null>;
  reserve(action: OperatorAction): Promise<{ task: Task; lease?: string }>;
  finalize(action: OperatorAction, lease: string, task: Task): Promise<Task>;
  unlock(action: OperatorAction, lease: string): Promise<void>;
  mailReady(now: string): Promise<boolean>;
  deliveries(now: string, recipients: string[], limit: number): Promise<Delivery[]>;
  beginDelivery(id: string, lease: string, now: string, payload: MailPayload): Promise<void>;
  finishDelivery(id: string, lease: string, now: string, status: string, reason?: string | null, providerId?: string): Promise<void>;
  mailWarning(now: string, reason?: string): Promise<void>;
}

const record = z.record(z.string(), z.unknown());
const mode = z.enum(["active", "shadow"]);
const kind = z.enum(["episodes", "calendar", "regions"]);
const time = z.iso.datetime({ offset: true });
const lease = z.uuid();
const taskId = z.string().min(1).max(180);
const short = z.string().max(300);
const limit = z.number().int().min(1).max(40);
const argsByOperation = {
  start: z.tuple([mode, time]),
  seed: z.tuple([mode, lease, time, z.array(record), z.array(z.string()), z.array(record)]),
  claim: z.tuple([mode, lease, time, kind, limit]),
  snapshots: z.tuple([mode, time]),
  complete: z.tuple([mode, lease, record, record]),
  fail: z.tuple([mode, lease, record, time, time, short]),
  finish: z.union([z.tuple([mode, lease, time]), z.tuple([mode, lease, time, short])]),
  board: z.tuple([mode]),
  task: z.tuple([mode, taskId]),
  reserve: z.tuple([record]),
  finalize: z.tuple([record, lease, record]),
  unlock: z.tuple([record, lease]),
  mailReady: z.tuple([time]),
  deliveries: z.tuple([time, z.array(z.email()).max(200), limit]),
  beginDelivery: z.tuple([lease, lease, time, record]),
  finishDelivery: z.union([
    z.tuple([lease, lease, time, short]),
    z.tuple([lease, lease, time, short, short]),
    z.tuple([lease, lease, time, short, short.nullable(), short]),
  ]),
  mailWarning: z.union([z.tuple([time]), z.tuple([time, short])]),
} satisfies Record<keyof DiscoveryStore, z.ZodType>;

export const discoveryRpc = z.strictObject({
  operation: z.enum(Object.keys(argsByOperation) as (keyof DiscoveryStore)[]),
  args: z.array(z.unknown()),
});

export { argsByOperation };
