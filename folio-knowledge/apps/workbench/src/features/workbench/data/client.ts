// 同源代理负责身份校验与上游认证，详见仓库 docs/api-contract.md §10。
export const API_BASE = "/api/v1";
export const isMockApi = import.meta.env.VITE_API_MODE === "mock";
export const usesWorkbenchSession = import.meta.env.VITE_WORKBENCH_SESSION === "1";

export function redirectIfSessionExpired(response: Response) {
  if (usesWorkbenchSession && response.status === 401) {
    window.location.replace("/login");
  }
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message);
    this.name = "ApiError";
    this.status = status;
    this.code = payload.code;
    this.details = payload.details;
  }

  get isRevisionConflict() {
    return this.status === 409 && this.code === "revision_conflict";
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: body == null ? undefined : { "Content-Type": "application/json" },
      body: body == null ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch (e) {
    throw new ApiError(0, { code: "network_error", message: String(e) });
  }

  redirectIfSessionExpired(res);
  const text = await res.text();
  const json: unknown = text ? JSON.parse(text) : null;

  if (!res.ok) {
    const err = (json as { error?: ApiErrorPayload } | null)?.error;
    throw new ApiError(res.status, {
      code: err?.code ?? `http_${res.status}`,
      message: err?.message ?? res.statusText,
      details: err?.details,
    });
  }
  return json as T;
}

export const apiGet = <T>(path: string) => request<T>("GET", path);
export const apiPost = <T>(path: string, body?: unknown) => request<T>("POST", path, body);

/** query string 工具：跳过 undefined / 空串 */
export function qs(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") search.set(k, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}
