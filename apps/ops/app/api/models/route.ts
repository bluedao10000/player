import { listModels } from "../../../src/server/pi/models";
import { OpsError } from "../../../src/server/pi/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    return Response.json(await listModels(new URL(request.url).searchParams.get("refresh") === "1"), { headers });
  } catch (error) {
    return Response.json({ error: error instanceof OpsError ? error.message : "模型列表读取失败" }, { status: 503, headers });
  }
}
