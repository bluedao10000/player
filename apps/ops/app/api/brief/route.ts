import { getBrief } from "../../../src/server/pi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await getBrief(), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "清晨简报暂不可用" }, { status: 503 });
  }
}
