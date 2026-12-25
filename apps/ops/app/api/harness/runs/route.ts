import { editorEmailHeader } from "@/src/server/access";
import { errorResponse, readJson } from "@/src/server/db/http";
import { OpsError } from "@/src/server/db/validation";
import { harnessTaskFamilies, importArtifact, listRuns, type HarnessTaskFamily } from "@/src/server/harness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseFamilyParam(value: string | null): HarnessTaskFamily | undefined {
  if (!value) return undefined;
  if ((harnessTaskFamilies as readonly string[]).includes(value)) return value as HarnessTaskFamily;
  throw new OpsError(400, "无效的 taskFamily 参数");
}

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const taskFamily = parseFamilyParam(url.searchParams.get("taskFamily"));
    const rawLimit = url.searchParams.get("limit");
    let limit: number | undefined;
    if (rawLimit !== null && rawLimit !== "") {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
        throw new OpsError(400, "limit 必须为 1 到 200 的整数");
      }
      limit = parsed;
    }
    const runs = await listRuns({ taskFamily, limit });
    return Response.json({ runs });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request, 2 * 1024 * 1024);
    const actor = request.headers.get(editorEmailHeader) || "operator";
    const result = await importArtifact(body, actor);
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    return errorResponse(error);
  }
}
