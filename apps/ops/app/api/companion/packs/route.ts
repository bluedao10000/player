import { coverage, publicCatalog } from "@/src/server/companion/coverage";
import { editorEmailHeader } from "@/src/server/access";
import { getCompanionCatalogSummary, stageCompanionPack } from "@/src/server/companion";
import { errorResponse, readJson } from "@/src/server/db/http";
import { OpsError } from "@/src/server/db/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawLimit = url.searchParams.get("limit");
    let limit = 100;
    if (rawLimit !== null && rawLimit !== "") {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
        throw new OpsError(400, "limit 必须为 1 到 500 的整数");
      }
      limit = parsed;
    }
    if (url.searchParams.has("coverage")) {
      const manifest = await publicCatalog() ?? (await getCompanionCatalogSummary(1)).manifest;
      const work = url.searchParams.get("coverage");
      if (work) return Response.json(await coverage(manifest, work));
      return Response.json({ enabled: manifest.enabled, count: Object.keys(manifest.packs).length,
        works: [...new Set(Object.values(manifest.packs).map(pack => pack.workId))].sort() });
    }
    return Response.json(await getCompanionCatalogSummary(limit));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    // Allow up to 16 MiB base64 JSON payload (atlas <= 8 MiB + fallback <= 2 MiB + JSON metadata).
    const body = await readJson(request, 16 * 1024 * 1024);
    const actor = request.headers.get(editorEmailHeader) || "operator";
    const result = await stageCompanionPack(body, actor);
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    return errorResponse(error);
  }
}
