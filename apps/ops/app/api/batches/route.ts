import { apply, snapshot } from "@/src/server/batch/queue";
import { errorResponse, readJson } from "@/src/server/db/http";
import { editorEmailHeader } from "@/src/server/access";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(await snapshot());
  } catch (e) {
    return errorResponse(e);
  }
}
export async function POST(request: Request) {
  try {
    await apply(await readJson(request, 4 * 1024 * 1024), request.headers.get(editorEmailHeader) || "operator");
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
