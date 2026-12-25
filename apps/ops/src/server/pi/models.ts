import { z } from "zod";
import { modelId, type ModelCatalog, type ModelSelection } from "../../contracts/model-selection";
import { boundedJson, isDemo, magpie, opsAgentEnabled, OpsError } from "./config";
import { directImageModel } from "./image-request";

const entry = z.object({
  id: modelId, display_name: z.string().optional(), tool_call: z.boolean().optional(),
  modalities: z.object({ input: z.array(z.string()).optional(), output: z.array(z.string()).optional() }).optional(),
});
const choice = (id: string, name?: string) => ({
  id, label: name?.trim().slice(0, 90) || id.split("/")[1].replace(/^gpt-image-/, "GPT-Image ").slice(0, 90),
});
let cache: { base: string; key: string; image: string; text: string; direct: boolean; until: number; catalog: ModelCatalog } | undefined;

export async function listModels(refresh = false): Promise<ModelCatalog> {
  if (isDemo()) return {
    text: [choice("demo/standard", "标准"), choice("demo/fast", "快速")],
    image: [choice("demo/poster", "海报")], defaults: { text: "demo/standard", image: "demo/poster" },
  };
  const gateway = magpie();
  if (!gateway) throw new OpsError("请先配置 Magpie 网关");
  const { base, key, image, text } = gateway;
  const direct = Boolean(process.env.MAGPIE_R2_IMAGE_BASE_URL || process.env.MAGPIE_R2_TASK_DIR);
  if (direct && image !== directImageModel) throw new OpsError("图片模型与直传服务不匹配");
  if (!refresh && cache && cache.until > Date.now() && cache.key === key && cache.base === base &&
      cache.image === image && cache.text === text && cache.direct === direct) return cache.catalog;
  try {
    const response = await fetch(base + "/models", {
      headers: { Authorization: "Bearer " + key }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error();
    const { data, has_more } = z.object({ data: z.array(z.unknown()), has_more: z.boolean().optional() })
      .parse(await boundedJson(response, 1024 * 1024));
    if (has_more) throw new Error();
    const texts = new Map<string, ReturnType<typeof choice>>();
    // Magpie's private image adapter has its own contract, separate from /models.
    const images = new Map([[image, choice(image)]]);
    for (const row of data) {
      const info = entry.safeParse(row);
      if (!info.success) continue;
      const { id, display_name, modalities, tool_call } = info.data;
      if (opsAgentEnabled() && id !== image && id !== text) continue;
      const item = choice(id, display_name);
      if (id === image || modalities?.output?.includes("image")) {
        if (!direct || id === image) images.set(id, item);
      } else if (tool_call !== false && modalities?.input?.includes("text") &&
          (!modalities.output || modalities.output.includes("text"))) texts.set(id, item);
    }
    const first = texts.values().next().value;
    if (!first) throw new Error();
    const catalog = { text: [...texts.values()], image: [...images.values()], defaults: { text: texts.has(text) ? text : first.id, image } };
    cache = { base, key, image, text, direct, catalog, until: Date.now() + 60_000 };
    return catalog;
  } catch {
    throw new OpsError("Magpie 模型列表暂不可用，请重试");
  }
}

export async function checkModels(selected: ModelSelection) {
  const catalog = await listModels();
  if (!catalog.text.some(m => m.id === selected.text) || !catalog.image.some(m => m.id === selected.image)) {
    throw new OpsError("所选模型已不可用，请刷新模型列表后重新选择");
  }
}
