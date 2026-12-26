import { syncPlayerMetrics } from "@/src/server/db";
import { errorResponse, requireBearer } from "@/src/server/db/http";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  try {
    requireBearer(request, process.env.OPS_METRICS_CRON_SECRET || process.env.CRON_SECRET);
    await syncPlayerMetrics();
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
