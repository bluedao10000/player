import { editorEmailHeader } from "@/src/server/access";
import { errorResponse, readJson } from "@/src/server/db/http";
import { autoRollbackRelease } from "@/src/server/harness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request, 64 * 1024);
    const actor = request.headers.get(editorEmailHeader) || "auto-rollback";
    return Response.json(await autoRollbackRelease(body, actor));
  } catch (error) {
    return errorResponse(error);
  }
}
