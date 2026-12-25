import { editorEmailHeader } from "../../../src/server/access";
import { readJson } from "../../../src/server/db/http";
import { OpsError } from "../../../src/server/db/validation";
import { EditorError } from "../../../src/server/editor/errors";
import { editorBoard, handleEditorAction } from "../../../src/server/editor";
import { actionRequest, taskId } from "../../../src/server/editor/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function actorFrom(request: Request) {
  const email = request.headers.get(editorEmailHeader)?.toLowerCase().trim();
  return email && email.length <= 254 && /^[^\s@,]+@[^\s@,]+$/.test(email) ? email : undefined;
}

function failure(error: unknown, action: string) {
  if (error instanceof EditorError) return json({ error: error.message }, error.status);
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  switch (status) {
    case 403: return json({ error: "这条待办已由其他编辑领取，或当前账号无权操作" }, status);
    case 404: return json({ error: "待办或稿件已更新，请刷新后查看" }, status);
    case 409: return json({ error: "有新修订或待办状态已变更，请读取最新版本后重试" }, status);
    case 429: return json({ error: "内容服务繁忙，请稍后重试" }, status);
    case 400:
    case 422: return json({
      error: action === "bind" ? "无法绑定季度，请核对作品标识和 Bangumi 条目"
        : action === "confirm" ? "无法确认播出时间，请核对国内分集证据"
        : "资料未通过校验，请核对本集阅读引子、角色场景及来源链接",
    }, 422);
    default: return json({
      error: action === "preview" ? "预览或角色试演暂不可用，稿件已保存时可稍后重试"
        : "剧集待办暂不可用，请稍后重试",
    }, 503);
  }
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("task");
  if (query !== null && !taskId.safeParse(query).success) return json({ error: "待办链接格式无效" }, 400);
  try {
    return json(await editorBoard(actorFrom(request), query ?? undefined));
  } catch (error) {
    return failure(error, "board");
  }
}

export async function POST(request: Request) {
  const actor = actorFrom(request);
  if (!actor) return json({ error: "请使用已验证的编辑账号" }, 403);
  let raw: unknown;
  try {
    raw = await readJson(request, 512 * 1024);
  } catch (error) {
    return json({ error: "编辑请求读取失败或内容过长" }, error instanceof OpsError ? error.status : 400);
  }
  const input = actionRequest.safeParse(raw);
  if (!input.success) return json({ error: "请检查时间、来源链接及稿件字段后重试" }, 422);
  try {
    return json(await handleEditorAction(input.data, actor, request.signal));
  } catch (error) {
    return failure(error, input.data.action);
  }
}
