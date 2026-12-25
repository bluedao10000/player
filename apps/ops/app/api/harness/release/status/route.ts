import { errorResponse } from "@/src/server/db/http";
import { OpsError } from "@/src/server/db/validation";
import { getReleaseStatus, harnessTaskFamilies, type HarnessTaskFamily } from "@/src/server/harness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawFamily = url.searchParams.get("taskFamily");
    let taskFamily: HarnessTaskFamily | undefined;
    if (rawFamily) {
      if (!(harnessTaskFamilies as readonly string[]).includes(rawFamily)) {
        throw new OpsError(400, "无效的 taskFamily 参数");
      }
      taskFamily = rawFamily as HarnessTaskFamily;
    }
    return Response.json(await getReleaseStatus(taskFamily));
  } catch (error) {
    return errorResponse(error);
  }
}
