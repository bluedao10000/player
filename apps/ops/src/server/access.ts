export interface AccessEnvironment {
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  OPS_ACCESS_TOKEN?: string;
  OPS_BASIC_EDITOR_EMAIL?: string;
  OPS_ORIGIN?: string;
  OPS_DEMO?: string;
  METRICS_TOKEN?: string;
  CRON_SECRET?: string;
  OPS_METRICS_CRON_SECRET?: string;
}

export interface EditorIdentity {
  email?: string;
}

export const cronPath = "/api/internal/cron";
export const discoveryCronPath = "/api/internal/discovery/run";
export const editorEmailHeader = "x-folio-ops-email";
export const eventStreamCacheControl = "private, no-store, no-transform";

export function discoveryCronEnabled(mode?: string): boolean {
  return mode === "active" || mode === "shadow";
}

const cfEmailHeader = "cf-access-authenticated-user-email";
const clockSkewSeconds = 30;
const jwksTtlMs = 300_000;
const jwksRefreshIntervalMs = 10_000;
const signingKeys = new Map<string, { fetchedAt: number; refreshUnknownAfter: number; keys: Map<string, CryptoKey> }>();
const encoder = new TextEncoder();

function accessIssuer(domain: string): string | undefined {
  const team = /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com)\/?$/i
    .exec(domain.trim())?.[1];
  return team && "https://" + team.toLowerCase();
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid token encoding");
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (byte) => byte.charCodeAt(0));
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid token or key");
  return input as Record<string, unknown>;
}

function tokenSection(value: string): Record<string, unknown> {
  return record(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(decodeBase64Url(value))));
}

async function publicKey(issuer: string, kid: string): Promise<CryptoKey | undefined> {
  const now = Date.now();
  const cached = signingKeys.get(issuer);
  const cacheUsable = cached && now - cached.fetchedAt < jwksTtlMs;
  if (cacheUsable) {
    const key = cached.keys.get(kid);
    if (key || now < cached.refreshUnknownAfter) return key;
    cached.refreshUnknownAfter = now + jwksRefreshIntervalMs;
  }
  const init = {
    cache: "no-store" as const,
    redirect: "error" as const,
    signal: AbortSignal.timeout(5_000),
  };
  const response = await fetch(issuer + "/cdn-cgi/access/certs", init);
  if (!response.ok) throw new Error("Access signing keys unavailable");
  const { keys: jsonKeys } = record(await response.json());
  if (!Array.isArray(jsonKeys)) throw new Error("Invalid Access signing keys");
  const keys = new Map<string, CryptoKey>();
  for (const item of jsonKeys) {
    const { kid: id, kty, alg, use, n, e } = record(item);
    if (kty !== "RSA" || (alg && alg !== "RS256") || (use && use !== "sig") ||
        typeof id !== "string" || typeof n !== "string" || typeof e !== "string") continue;
    const key = await crypto.subtle.importKey(
      "jwk", { kty, n, e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
    );
    keys.set(id, key);
  }
  const key = keys.get(kid);
  signingKeys.set(issuer, {
    fetchedAt: now,
    refreshUnknownAfter: cacheUsable || !key ? now + jwksRefreshIntervalMs : 0,
    keys,
  });
  return key;
}

function numericDate(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validEditorEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 &&
    /^[!-~]+$/.test(value) && /^[^@]+@[^@]+$/.test(value);
}

async function verifyAccess(assertion: string, issuer: string, audience: string): Promise<string | undefined> {
  if (!assertion || assertion.length > 16_384) return;
  try {
    const parts = assertion.split(".");
    if (parts.length !== 3) return;
    const [header, payload, signature] = parts;
    const { alg, kid, crit } = tokenSection(header);
    if (alg !== "RS256" || typeof kid !== "string" || !kid || kid.length > 256 || crit !== undefined) return;
    const { aud, email, exp, iat, iss, nbf, type } = tokenSection(payload);
    const now = Math.floor(Date.now() / 1000);
    if (iss !== issuer || type !== "app" || !Array.isArray(aud) || !aud.includes(audience) ||
        !numericDate(exp) || exp <= now || !numericDate(iat) || iat >= exp || iat > now + clockSkewSeconds ||
        (nbf !== undefined && (!numericDate(nbf) || nbf >= exp || nbf > now + clockSkewSeconds)) ||
        !validEditorEmail(email)) return;
    const bytes = decodeBase64Url(signature);
    const key = await publicKey(issuer, kid);
    if (key && await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes, encoder.encode(header + "." + payload))) {
      return email;
    }
  } catch {
    return;
  }
}

async function equalSecret(actual: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([actual, expected].map((value) => crypto.subtle.digest("SHA-256", encoder.encode(value))));
  const right = new Uint8Array(b);
  return new Uint8Array(a).reduce((difference, byte, index) => difference | (byte ^ right[index]), 0) === 0;
}

function localAddress(host: string): boolean {
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
}

export function addSecurityHeaders(headers: Headers): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
}

function reject(status: number, error: string, challenge?: string): Response {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  addSecurityHeaders(headers);
  if (challenge) headers.set("WWW-Authenticate", challenge);
  if (status === 405) headers.set("Allow", "POST");
  return Response.json({ error }, { status, headers });
}

export async function authorize(
  request: Request, env: AccessEnvironment, allowLocalDemo = false,
): Promise<EditorIdentity | Response> {
  const url = new URL(request.url);
  const authorization = request.headers.get("authorization") ?? "";
  const cron = url.pathname === "/api/internal/batches" || url.pathname === cronPath || url.pathname === discoveryCronPath;
  if (url.pathname === "/api/metrics" || cron) {
    if (request.method !== "POST") return reject(405, "需要 POST");
    const secret = url.pathname === cronPath ? env.OPS_METRICS_CRON_SECRET || env.CRON_SECRET
      : cron ? env.CRON_SECRET : env.METRICS_TOKEN;
    if (!secret) return reject(503, "接口暂不可用");
    const bearer = /^Bearer +([^\s]+)$/i.exec(authorization)?.[1] ?? "";
    return await equalSecret(bearer, secret) ? {} : reject(401, "身份验证失败");
  }

  let email: string | undefined;
  if (env.CF_ACCESS_TEAM_DOMAIN || env.CF_ACCESS_AUD) {
    const issuer = env.CF_ACCESS_TEAM_DOMAIN && accessIssuer(env.CF_ACCESS_TEAM_DOMAIN);
    if (!issuer || !env.CF_ACCESS_AUD) return reject(503, "工作台访问配置不完整");
    email = await verifyAccess(request.headers.get("cf-access-jwt-assertion") ?? "", issuer, env.CF_ACCESS_AUD);
    if (!email) return reject(403, "需要有效的工作台访问凭证");
  } else if (env.OPS_ACCESS_TOKEN) {
    const credentials = /^Basic +([^\s]+)$/i.exec(authorization)?.[1] ?? "";
    const encoded = btoa(String.fromCharCode(...encoder.encode("ops:" + env.OPS_ACCESS_TOKEN)));
    if (!await equalSecret(credentials, encoded)) {
      return reject(401, "需要运营账号", 'Basic realm="Folio Ops", charset="UTF-8"');
    }
    const configuredEmail = env.OPS_BASIC_EDITOR_EMAIL?.trim();
    if (env.OPS_DEMO !== "1" && validEditorEmail(configuredEmail)) email = configuredEmail;
  } else if (!allowLocalDemo || env.OPS_DEMO !== "1" ||
             !localAddress(url.hostname) || !localAddress(request.headers.get("host") ?? url.host)) {
    return reject(503, "未配置工作台访问凭证");
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    // Next normalizes loopback IPs in request.url to localhost. Match the browser's actual local Host.
    const host = request.headers.get("host");
    const origin = env.OPS_ORIGIN || (allowLocalDemo && localAddress(url.hostname) && host && localAddress(host)
      ? url.protocol + "//" + host : url.origin);
    if (request.headers.get("origin") !== origin) return reject(403, "请求来源不匹配");
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return reject(415, "需要 JSON");
  }
  return { email };
}

export function editorRequestHeaders(request: Request, identity: EditorIdentity): Headers {
  const headers = new Headers(request.headers);
  headers.delete(cfEmailHeader);
  headers.delete(editorEmailHeader);
  if (identity.email) headers.set(editorEmailHeader, identity.email);
  return headers;
}
