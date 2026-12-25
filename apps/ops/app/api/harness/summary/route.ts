import { errorResponse } from "@/src/server/db/http";
import { getSummary } from "@/src/server/harness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    return Response.json(await getSummary());
  } catch (error) {
    return errorResponse(error);
  }
}
