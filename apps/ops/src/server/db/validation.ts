import { z } from "zod";
import { visualStyles, type PackChange, type PackStatus } from "../../contracts/ops-types";

export class OpsError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "OpsError";
  }
}

export const uuid = z.uuid().transform((value) => value.toLowerCase());
export const slug = z.string().max(160).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"));
export const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
export const httpUrl = text(8192).refine((value) => {
  if (!/^https?:\/\//i.test(value) || /[\\\u0000-\u001f\u007f]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch {
    return false;
  }
});

export const channels = z.enum(["xiaohongshu", "bilibili", "community", "tieba"]);
const packStatus = z.enum(["DRAFT", "RETURNED", "APPROVED", "PUBLISHED", "ARCHIVED"]);
export const visualStyle = z.enum(visualStyles);
export const mediaUrl = z.string()
  .regex(/^\/api\/media\/[^/]+$/)
  .transform((value) => value.slice("/api/media/".length))
  .pipe(uuid)
  .transform((id) => `/api/media/${id}`);

export const packFilters = z.strictObject({
  packIds: z.array(uuid).max(500).optional(),
  workSlug: slug.optional(),
  status: packStatus.optional(),
  visualStyle: visualStyle.optional(),
  channel: channels.optional(),
  minRate: z.number().min(0).max(1).optional(),
  search: text(300).optional(),
});

const counter = z.number().int().min(0).max(2_147_483_647);
const packChange = z.strictObject({
  packId: uuid,
  version: counter.min(1),
  status: packStatus.exclude(["DRAFT","RETURNED"]),
  externalPostUrl: httpUrl.optional(),
}).refine((change) => (change.status === "PUBLISHED") === (change.externalPostUrl !== undefined));

export const packChangesRequest = z.strictObject({ changes: z.array(packChange).min(1).max(500) })
  .refine(({ changes }) => new Set(changes.map((change) => change.packId)).size === changes.length);

export const packDeleteRequest = z.strictObject({
  packId: uuid,
  version: counter.min(1),
});

export function canUpdatePackStatus(current: PackStatus, next: PackChange["status"]): boolean {
  return current === "DRAFT"
    || (current === "APPROVED" && next === "PUBLISHED")
    || (current !== "ARCHIVED" && current !== "RETURNED" && next === "ARCHIVED");
}

export const metricsUpdate = z.strictObject({
  utmContent: uuid,
  syncedAt: instant,
  clicks: counter,
  guestTurn1Users: counter,
  guestTurn2Users: counter,
  guestTurn3Users: counter.optional(),
  claimedUsers: counter.optional(),
  registeredUsers: counter,
}).refine((row) => row.clicks >= row.guestTurn1Users
  && row.guestTurn1Users >= row.guestTurn2Users
  && (row.guestTurn3Users === undefined || row.guestTurn2Users >= row.guestTurn3Users)
  && (row.claimedUsers === undefined || (row.claimedUsers >= row.registeredUsers && row.claimedUsers <= row.guestTurn1Users))
  && row.guestTurn2Users >= row.registeredUsers);

export const metricsRequest = z.strictObject({ rows: z.array(metricsUpdate).max(500) })
  .refine(({ rows }) => new Set(rows.map((row) => row.utmContent)).size === rows.length);

export function parseOps<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new OpsError(400, "请求参数无效");
  return parsed.data;
}
