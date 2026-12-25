import { store } from "@/src/server/db";
import { errorResponse, readJson, requireBearer } from "@/src/server/db/http";
import { metricsRequest, parseOps } from "@/src/server/db/validation";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  try {
    requireBearer(request, process.env.METRICS_TOKEN);
    const { rows } = parseOps(metricsRequest, await readJson(request, 256 * 1024));
    await store.metrics(rows);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
