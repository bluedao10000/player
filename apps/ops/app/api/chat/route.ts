import { runChat } from "../../../src/server/pi";
import { boundedJson } from "../../../src/server/pi/config";
import { chatRequest } from "../../../src/server/pi/validation";
import type { OpsEvent } from "../../../src/contracts/ops-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await boundedJson(new Response(request.body), 65536);
  } catch {
    return Response.json({ error: "对话请求必须是 64 KB 以内的 JSON" }, { status: 400 });
  }
  const parsed = chatRequest.safeParse(input);
  if (!parsed.success) return Response.json({ error: "对话参数无效" }, { status: 400 });

  const disconnected = new AbortController();
  const signal = AbortSignal.any([request.signal, disconnected.signal]);
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (!closed && !signal.aborted) controller.enqueue(encoder.encode(text));
      };
      let sentDone = false;
      let sentError = false;
      const emit = (event: OpsEvent) => {
        if (sentDone || (event.type === "error" && sentError)) return;
        sentDone ||= event.type === "done";
        sentError ||= event.type === "error";
        write(`data: ${JSON.stringify(event)}\n\n`);
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        signal.removeEventListener("abort", finish);
        if (!canceled) controller.close();
      };
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) return finish();
      heartbeat = setInterval(() => write(": ping\n\n"), 12000);
      void runChat(parsed.data, emit, signal).catch(() => {
        emit({ type: "error", message: "对话连接异常" });
        emit({ type: "done" });
      }).finally(finish);
    },
    cancel() {
      canceled = true;
      clearInterval(heartbeat);
      disconnected.abort();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
