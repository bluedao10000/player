import { timingSafeEqual } from "node:crypto";
import { OpsError } from "./validation";

export function requireBearer(request: Request, token: string | undefined): void {
  if (!token) throw new OpsError(503, "接口暂不可用");
  const expected = Buffer.from(token);
  const supplied = /^Bearer +([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const actual = Buffer.from(supplied ?? "");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new OpsError(401, "身份验证失败");
  }
}

export async function readJson(input: Request | Response, limit = 64 * 1024): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(input.headers.get("content-type") ?? "")) {
    throw new OpsError(415, "需要 JSON 请求");
  }
  const reader = input.body?.getReader();
  if (!reader) throw new OpsError(400, "缺少 JSON 内容");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw new OpsError(413, "JSON 内容过大");
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
      .decode(Buffer.concat(chunks, length))) as unknown;
  } catch (error) {
    if (error instanceof OpsError) throw error;
    throw new OpsError(400, "JSON 内容无效");
  } finally {
    reader.releaseLock();
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof OpsError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  return Response.json({ error: "操作暂时无法完成" }, { status: 500 });
}
