import { editorEmailHeader } from "@/src/server/access";
import { reviewCompanionPack } from "@/src/server/companion";
import { errorResponse, readJson } from "@/src/server/db/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request, 64 * 1024);
    const actor = request.headers.get(editorEmailHeader) || "operator";
    const pack = await reviewCompanionPack(body, actor);
    return Response.json({ pack });
  } catch (error) {
    return errorResponse(error);
  }
}
