/**
 * stream —— Agent 编排的 SSE 客户端（real 模式使用；mock 模式由 scripts.ts 替代）。
 *
 * 协议（详见 docs/api-contract.md §8）：
 *   POST /api/v1/agent/runs  →  text/event-stream
 *   事件序列：run_started → thinking_step* → tool_call* → token* → artifact* → follow_ups? → done | error
 * 前端按序消费即可驱动 AgentMessage 的 thinking → streaming → revealing → done 编排。
 *
 * 断线策略：EventSource 不支持 POST，故用 fetch + ReadableStream 解析；
 * 中断后由调用方决定是否用 GET /agent/runs/:id/events 回放补齐（规格书 §7.6）。
 */
import { API_BASE, redirectIfSessionExpired } from "../data/client";
import type { ChatArtifact, ContextTag, PageId } from "../types";

export interface AgentRunRequest {
  intent: string;
  model?: string;
  context: {
    page: PageId;
    scope: string;
    tags: ContextTag[];
    /** @ 提及的作品等实体引用 */
    mentions?: Array<{ kind: string; id: string }>;
  };
  /** 已有会话 id（后端续写）；null/缺省表示新会话 */
  conversation_id?: string | null;
}

export type AgentStreamEvent =
  | { type: "run_started"; run_id: string; conversation_id: string }
  | { type: "thinking_step"; id: string; label: string; detail?: string }
  | { type: "tool_call"; id: string; tool: string; label: string; status: "running" | "done" | "error"; duration_ms?: number }
  | { type: "token"; t: string }
  | { type: "artifact"; artifact: ChatArtifact }
  | { type: "follow_ups"; items: string[] }
  | { type: "done"; run_id: string; usage?: { input_tokens?: number; output_tokens?: number; cost?: number; currency?: string } }
  | { type: "error"; code: string; message: string; retryable?: boolean };

export interface AgentStreamHandlers {
  onEvent: (e: AgentStreamEvent) => void;
  onError?: (e: Error) => void;
  onDone?: () => void;
}

/** 解析 SSE 数据帧（data: {...}\n\n） */
async function parseSse(body: ReadableStream<Uint8Array>, emit: (e: AgentStreamEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() ?? "";
    for (const frame of frames) {
      const dataLine = frame
        .split("\n")
        .find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      const payload = dataLine.slice(5).trim();
      if (payload === "[DONE]") return;
      emit(JSON.parse(payload) as AgentStreamEvent);
    }
  }
}

/**
 * 发起一次 Agent 编排。返回 AbortController 用于"停止生成"（规格书 §7.5）。
 */
export function streamAgentRun(req: AgentRunRequest, handlers: AgentStreamHandlers): AbortController {
  const ctrl = new AbortController();
  (async () => {
    try {
      const res = await fetch(`${API_BASE}/agent/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(req),
        credentials: "same-origin",
        signal: ctrl.signal,
      });
      redirectIfSessionExpired(res);
      if (!res.ok || !res.body) {
        throw new Error(`agent run failed: HTTP ${res.status}`);
      }
      await parseSse(res.body, handlers.onEvent);
      handlers.onDone?.();
    } catch (e) {
      if ((e as Error).name === "AbortError") return; // 用户主动停止：静默结束
      handlers.onError?.(e as Error);
    }
  })();
  return ctrl;
}
