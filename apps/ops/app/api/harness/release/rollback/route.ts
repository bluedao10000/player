import { editorEmailHeader } from "@/src/server/access";
import { errorResponse, readJson } from "@/src/server/db/http";
import { rollbackRelease } from "@/src/server/harness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request, 64 * 1024);
    const actor = request.headers.get(editorEmailHeader) || "operator";
    return Response.json(await rollbackRelease(body, actor));
  } catch (error) {
    return errorResponse(error);
  }
}
