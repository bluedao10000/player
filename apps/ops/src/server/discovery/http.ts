import { readJson } from "../db/http";
import { httpUrl, OpsError } from "../db/validation";
import type { SourceRecord } from "../../contracts/discovery";

export class SourceError extends Error {
  constructor(readonly status: number, readonly retryAt?: string) {
    super("来源请求失败");
  }
}

export function endpoint(name: string, fallback?: string): URL {
  const raw = process.env[name]?.trim() || fallback;
  if (!raw || !httpUrl.safeParse(raw).success) throw new SourceError(0);
  const address = new URL(raw);
  if (address.search || address.hash) throw new SourceError(0);
  return address;
}

export function child(address: URL, path: string): URL {
  const result = new URL(address);
  result.pathname = result.pathname.replace(/\/$/, "") + path;
  return result;
}

export function userAgent(): HeadersInit {
  return { "user-agent": "FolioOpsDiscovery/1.0 (https://github.com/bluedao10000/player)" };
}

export async function requestJson<T>(
  address: URL, init: RequestInit, limit: number, signal?: AbortSignal, timeout = 8_000,
  inspect?: (headers: Headers) => void,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  const timeoutSignal = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(address, {
      ...init,
      cache: "no-store",
      headers,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) {
      const retry = response.headers.get("retry-after");
      const retryAt = retry ? (Number.isFinite(Number(retry)) ? `+${retry}` : retry) : undefined;
      await response.body?.cancel();
      throw new SourceError(response.status, retryAt);
    }
    inspect?.(response.headers);
    return await readJson(response, limit) as T;
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError(0);
  }
}

const discovery = new Set(["inventory", "ingest"]);
const editor = new Set([
  "bind", "state", "save", "preview", "publish-japan", "publish", "withdraw", "released-roleplay", "today-releases",
]);

export function useOperationsApi(): boolean {
  switch (process.env.FOLIO_OPS_READ_MODE ?? "") {
    case "": return false;
    case "api": return true;
    default: throw new OpsError(503, "FOLIO_OPS_READ_MODE 配置无效");
  }
}

const safeMessages: Record<number, string> = {
  400: "内容参数无效",
  401: "内容服务认证失败",
  403: "内容服务权限不足",
  404: "内容服务未找到指定记录",
  409: "内容版本已更新，请刷新后重试",
  422: "内容尚未通过校验，请检查来源、分集和稿件",
  429: "内容服务繁忙，请稍后重试",
  503: "内容服务暂不可用",
};

export async function knowledge<T>(
  operation: string, body: unknown, options?: { email: string; key: string }, signal?: AbortSignal,
): Promise<T> {
  if (!discovery.has(operation) && !editor.has(operation)) throw new OpsError(404, "未知内容操作");
  const discoveryToken = process.env.KNOWLEDGE_DISCOVERY_TOKEN?.trim();
  const editorToken = process.env.KNOWLEDGE_EDITOR_TOKEN?.trim();
  const token = discovery.has(operation) ? discoveryToken : editorToken;
  const accessId = process.env.KNOWLEDGE_OPS_CF_CLIENT_ID?.trim();
  const accessSecret = process.env.KNOWLEDGE_OPS_CF_CLIENT_SECRET?.trim();
  try {
    if (!token || discoveryToken === editorToken || !!accessId !== !!accessSecret) {
      throw new SourceError(503);
    }
    const origin = endpoint("KNOWLEDGE_OPS_URL");
    const loopback = origin.hostname === "localhost" || origin.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/u.test(origin.hostname);
    if (origin.protocol !== "https:" && !loopback) throw new SourceError(503);
    const address = child(origin, `/internal/ops/${operation}`);
    return await requestJson<T>(address, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(accessId && accessSecret ? { "CF-Access-Client-Id": accessId, "CF-Access-Client-Secret": accessSecret } : {}),
        ...(options ? { "X-Folio-Ops-Email": options.email, "Idempotency-Key": options.key } : {}),
      },
      body: JSON.stringify(body),
    }, operation === "inventory" ? 16 * 1024 * 1024 : 2 * 1024 * 1024, signal,
    operation === "preview" ? 45_000 : 12_000);
  } catch (error) {
    const code = error instanceof SourceError ? error.status : 0;
    const status = code in safeMessages ? code : 503;
    throw new OpsError(status, safeMessages[status]);
  }
}

export async function ingest(
  source: "bangumi" | "bangumi-data", scope: string, records: SourceRecord[], signal?: AbortSignal,
): Promise<void> {
  // Collection records are idempotent by source, scope and stable external keys.
  const batch = 400;
  for (let start = 0; start < records.length; start += batch) {
    const result = await knowledge<{ ok: boolean }>("ingest", { source, scope, records: records.slice(start, start + batch) }, undefined, signal);
    if (result?.ok !== true) throw new OpsError(503, "内容服务未确认收录");
  }
}

export function https(value: string): string | undefined {
  if (!httpUrl.safeParse(value).success || !value.startsWith("https://")) return undefined;
  return value;
}

export function canonicalInstant(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(value)) return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  const date = value.slice(0, 10);
  if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) return undefined;
  return new Date(timestamp).toISOString();
}
