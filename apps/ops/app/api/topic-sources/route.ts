import { z } from "zod";
import { taskId } from "@/src/server/editor/schema";
import { getTask } from "@/src/server/discovery";
import { getHooks } from "@/src/server/pi/knowledge";
import { parseOps } from "@/src/server/db/validation";
import { readJson, errorResponse } from "@/src/server/db/http";
import { eligibleTask, matchEpisode } from "@/src/contracts/batch";

export const runtime = "nodejs";
const query = z
  .array(z.strictObject({ id: taskId, version: z.number().int().positive() }))
  .min(1)
  .max(4);

// The discovery summary is not a published scene. Resolve the actual chapter before promotion.
export async function POST(request: Request) {
  try {
    const items = parseOps(query, await readJson(request));
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const results = await Promise.all(
      items.map(async ({ id, version }) => {
        const task = await getTask(id);
        if (!task || task.version !== version || !eligibleTask(task))
          return { id, error: "待办已变更，刷新后再查找" };
        try {
          const { highlights, questions, conflicts, ...episode } = await getHooks(
            { workSlug: task.work!, chapterSlug: task.chapter! },
            signal,
          );
          if (!matchEpisode(task, episode)) return { id, error: "分集编号或上线时间不符" };
          return { id, episode };
        } catch {
          return { id, error: "暂未取得公开剧情或可用角色场景" };
        }
      }),
    );
    return Response.json(results);
  } catch (error) {
    return errorResponse(error);
  }
}
