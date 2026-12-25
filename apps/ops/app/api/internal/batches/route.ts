import { tick } from "@/src/server/batch/worker";
import { requireBearer, errorResponse } from "@/src/server/db/http";
export const runtime = "nodejs";
export async function POST(req: Request) {
  try {
    requireBearer(req, process.env.CRON_SECRET);
    return Response.json({ worked: await tick() });
  } catch (e) {
    return errorResponse(e);
  }
}
