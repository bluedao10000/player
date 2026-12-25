import { editorEmailHeader } from "@/src/server/access";
import { executeCompanionPublishAction } from "@/src/server/companion";
import { errorResponse, readJson } from "@/src/server/db/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request, 64 * 1024);
    const actor = request.headers.get(editorEmailHeader) || "operator";
    const result = await executeCompanionPublishAction(body, actor);
    return Response.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
