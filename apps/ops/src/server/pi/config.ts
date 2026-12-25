import { BlockList, isIP } from "node:net";
import { resolve } from "node:path";
import type { Provider } from "../../contracts/ops-types";

export class OpsError extends Error {}

export const isDemo = () => process.env.OPS_DEMO === "1";

export const appRoot = () => resolve(process.env.OPS_APP_ROOT?.trim() || process.cwd());

export const piProviders = { gemini: "google", openai: "openai" } as const;

export function modelNames(): Record<Provider, string> {
  return {
    gemini: process.env.OPS_GEMINI_MODEL?.trim() || "gemini-3.1-pro-preview",
    openai: process.env.OPS_OPENAI_MODEL?.trim() || "gpt-5",
  };
}

export function imageModel(provider: Provider) {
  return provider === "gemini"
    ? process.env.OPS_GEMINI_IMAGE_MODEL?.trim() || "gemini-nano-banana-3"
    : process.env.OPS_OPENAI_IMAGE_MODEL?.trim() || "gpt-image-2";
}

export function apiKey(provider: Provider) {
  if (opsAgentEnabled()) throw new OpsError("私网 Agent 禁止直连模型");
  return provider === "gemini"
    ? process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim()
    : process.env.OPENAI_API_KEY?.trim();
}

export function httpUrl(value: string) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // The caller reports a source-specific error.
  }
  return undefined;
}

export function configuredUrl(value: string | undefined, label: string) {
  const url = value && httpUrl(value);
  if (!url) throw new OpsError(`请配置有效的 ${label} 地址`);
  return url;
}

export function publicError(error: unknown, fallback: string) {
  return error instanceof OpsError ? error.message : fallback;
}

export function upstreamSignal(signal: AbortSignal, timeout: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
}

/** Allow a disconnected listener to leave shared work without canceling other consumers. */
export async function waitWithSignal<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([task, canceled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export async function boundedJson(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing response body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Response limit exceeded");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export function opsAgentEnabled() {
  return !isDemo() && Boolean(process.env.FOLIO_AGENT_OPS_URL || process.env.FOLIO_AGENT_OPS_TOKEN);
}

function privateAgent() {
  const raw = process.env.FOLIO_AGENT_OPS_URL?.trim();
  const url = raw && httpUrl(raw);
  const key = process.env.FOLIO_AGENT_OPS_TOKEN?.trim();
  if (!raw || !url || raw.replace(/\/$/, "") !== url.origin || url.port === "0" || !key || !/^[\w-]{32,128}$/.test(key)) {
    throw new OpsError("请检查私网 Agent 地址和 Ops 专用令牌");
  }
  // An IP literal pins the destination without resolving a caller-controlled hostname.
  const allowed = new BlockList();
  allowed.addSubnet("127.0.0.0", 8);
  allowed.addAddress("::1", "ipv6");
  if (url.protocol === "https:") {
    allowed.addSubnet("10.0.0.0", 8);
    allowed.addSubnet("172.16.0.0", 12);
    allowed.addSubnet("192.168.0.0", 16);
    allowed.addSubnet("100.64.0.0", 10);
    allowed.addSubnet("fc00::", 7, "ipv6");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host) || !allowed.check(host, isIP(host) === 6 ? "ipv6" : "ipv4")) {
    throw new OpsError("Agent 需要私网 HTTPS 或回环测试地址");
  }
  if (["MAGPIE_BASE_URL", "MAGPIE_API_KEY", "MAGPIE_CONTENT_MODEL", "MAGPIE_IMAGE_MODEL",
    "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "FOLIO_AGENT_TOKEN",
    "MAGPIE_R2_IMAGE_BASE_URL", "MAGPIE_R2_TASK_DIR"].some(name => process.env[name]?.trim())) {
    throw new OpsError("私网 Agent 不能混用上游配置或 R2 直传适配器");
  }
  return { base: url.origin + "/internal/ops/v1", key, text: "agent/text", image: "agent/image" };
}

function withTransport(gateway: { base: string; key: string; text: string; image: string }) {
  const transport: typeof fetch = (input, init) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target !== gateway.base + "/responses") throw new OpsError("文字模型地址不匹配");
    return fetch(input, { ...init, redirect: "error" });
  };
  return { ...gateway, transport };
}

// A partially configured gateway must never fall back to a provider credential.
export function magpie() {
  if (opsAgentEnabled()) return withTransport(privateAgent());
  const { MAGPIE_BASE_URL, MAGPIE_CONTENT_MODEL, MAGPIE_IMAGE_MODEL, MAGPIE_API_KEY } = process.env;
  if (isDemo() || ![MAGPIE_BASE_URL, MAGPIE_CONTENT_MODEL, MAGPIE_IMAGE_MODEL, MAGPIE_API_KEY].some(v => v?.trim())) return;
  const url = MAGPIE_BASE_URL && httpUrl(MAGPIE_BASE_URL);
  if (!url || url.search || url.hash || !/\/v1\/?$/.test(url.pathname) ||
      (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(url.hostname))) {
    throw new OpsError("请检查 Magpie 网关地址");
  }
  const key = MAGPIE_API_KEY?.trim();
  const text = MAGPIE_CONTENT_MODEL?.trim();
  const image = MAGPIE_IMAGE_MODEL?.trim();
  const route = /^[\w.-]+\/[\w.-]+$/;
  if (!key || !text || !image || !route.test(text) || !route.test(image)) {
    throw new OpsError("请检查 Magpie 网关密钥和模型路由");
  }
  const base = url.href.replace(/\/$/, "");
  return withTransport({ base, key, text, image });
}
