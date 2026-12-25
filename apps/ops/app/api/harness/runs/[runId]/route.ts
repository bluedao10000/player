import { errorResponse } from "@/src/server/db/http";
import { OpsError } from "@/src/server/db/validation";
import { getRun } from "@/src/server/harness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ runId: string }> }): Promise<Response> {
  try {
    const { runId } = await context.params;
    const run = await getRun(runId);
    if (!run) throw new OpsError(404, "找不到对应的 Harness 评测记录");
    return Response.json({ run });
  } catch (error) {
    return errorResponse(error);
  }
}
