import {
  addSecurityHeaders, authorize, cronPath, discoveryCronEnabled, discoveryCronPath, editorEmailHeader,
  editorRequestHeaders, eventStreamCacheControl, type AccessEnvironment,
} from "../src/server/access";
import { uuid } from "../src/server/db/validation";

export const databaseHost = "folio-db.internal";
const mediaPrefix = "/api/media/";
const containerCount = 3;

type MediaObject = { size: number; body?: ReadableStream };

export interface EdgeEnvironment extends AccessEnvironment {
  MEDIA_BUCKET: {
    get(key: string): Promise<MediaObject | null>;
    head(key: string): Promise<MediaObject | null>;
  };
  PLAYER_METRICS_URL?: string;
  OPS_DISCOVERY_MODE?: string;
}

export type ForwardToContainer = (request: Request, slot: number) => Promise<Response>;

function securedHeaders(source?: HeadersInit): Headers {
  const headers = new Headers(source);
  addSecurityHeaders(headers);
  return headers;
}

function edgeError(status: number, error: string, allow?: string): Response {
  const headers = securedHeaders({ "Cache-Control": "private, no-store" });
  if (allow) headers.set("Allow", allow);
  return Response.json({ error }, { status, headers });
}

function editorSlot(email?: string): number {
  let hash = 0;
  for (const letter of (email ?? "").toLowerCase()) {
    hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0;
  }
  return hash % containerCount;
}

async function serveMedia(request: Request, id: string, bucket: EdgeEnvironment["MEDIA_BUCKET"]): Promise<Response> {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) return edgeError(404, "图片不存在");
  if (request.method !== "GET" && request.method !== "HEAD") return edgeError(405, "需要 GET 或 HEAD", "GET, HEAD");
  const key = "media/" + parsed.data + ".png";
  try {
    const object = request.method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
    if (!object) return edgeError(404, "图片不存在");
    return new Response(object.body ?? null, {
      headers: securedHeaders({
        "Cache-Control": "private, max-age=60",
        "Content-Length": String(object.size),
        "Content-Type": "image/png",
      }),
    });
  } catch {
    return edgeError(503, "图片服务暂不可用");
  }
}

export async function handleEdge(
  request: Request, env: EdgeEnvironment, forward: ForwardToContainer,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === databaseHost) return edgeError(404, "请求不存在");
  const access = await authorize(request, env);
  if (access instanceof Response) return access;
  if (url.pathname.startsWith(mediaPrefix)) {
    return serveMedia(request, url.pathname.slice(mediaPrefix.length), env.MEDIA_BUCKET);
  }

  const requestHeaders = editorRequestHeaders(request, access);
  requestHeaders.delete("cf-container-target-port");
  requestHeaders.delete("x-middleware-subrequest");
  if (url.pathname === "/api/chat") requestHeaders.set("Accept-Encoding", "identity");
  const upstream = await forward(new Request(request, { headers: requestHeaders }), editorSlot(access.email));
  const headers = securedHeaders(upstream.headers);
  headers.delete(editorEmailHeader);
  headers.delete("cf-access-authenticated-user-email");
  if (/^text\/event-stream(?:\s*;|$)/i.test(headers.get("Content-Type") ?? "")) {
    headers.set("Cache-Control", eventStreamCacheControl);
    headers.set("X-Accel-Buffering", "no");
  } else if (url.pathname.startsWith("/_next/static/") && upstream.ok) {
    headers.set("Cache-Control", "private, max-age=31536000, immutable");
  } else {
    headers.set("Cache-Control", "private, no-store");
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
}

export async function runMetricsCron(
  env: Pick<EdgeEnvironment, "CRON_SECRET" | "PLAYER_METRICS_URL">, forward: ForwardToContainer,
): Promise<void> {
  if (!env.PLAYER_METRICS_URL?.trim()) return;
  if (!env.CRON_SECRET) throw new Error("Metrics cron requires CRON_SECRET");
  const response = await forwardCron(cronPath, env.CRON_SECRET, forward);
  if (!response.ok) throw new Error("Metrics cron returned HTTP " + response.status);
}

export async function runDiscoveryCron(
  env: Pick<EdgeEnvironment, "CRON_SECRET" | "OPS_DISCOVERY_MODE">, forward: ForwardToContainer,
): Promise<void> {
  if (!discoveryCronEnabled(env.OPS_DISCOVERY_MODE)) return;
  if (!env.CRON_SECRET?.trim()) throw new Error("Discovery cron requires CRON_SECRET");
  try {
    const response = await forwardCron(discoveryCronPath, env.CRON_SECRET, forward);
    if (response.ok) return;
  } catch {
    // Container errors can include internal connection details.
  }
  throw new Error("Discovery cron failed");
}

async function forwardCron(path: string, secret: string, forward: ForwardToContainer): Promise<Response> {
  const request = new Request("https://folio-ops.internal" + path, {
    method: "POST",
    headers: { authorization: "Bearer " + secret },
  });
  const response = await forward(request, 0);
  await response.body?.cancel();
  return response;
}
