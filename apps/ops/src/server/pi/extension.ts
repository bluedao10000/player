import { defineTool, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import type { ToolInputs, ToolName, ToolOutputs } from "../../contracts/ops-types";
import type { CampaignTurn } from "./campaign";
import { OpsError } from "./config";
import { toolInputs } from "./validation";

export const toolLabels: Record<ToolName, string> = {
  folio_get_episode_hooks: "读取当集剧情",
  generate_creative_meme: "生成图 1",
  edit_creative_meme: "修订图 1",
  render_slide2_chat: "试演并渲染图 2",
  manage_packs: "查询图文包或预览变更",
};

export const toolNames = Object.keys(toolLabels) as ToolName[];

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(toolLabels, name);
}

function modelResult(output: ToolOutputs[ToolName]) {
  if ("kind" in output && (output.kind === "records" || output.kind === "insights")) {
    const { packs } = output;
    return {
      kind: output.kind, count: packs.length,
      ...(output.kind === "insights" && { recommendation: output.recommendation }),
      packs: packs.slice(0, 20).map(({ id, title, workSlug, status, visualStyle, link }) => ({
        id, title, workSlug, status, visualStyle, channel: link.channel,
        clicks: link.clicks, guestTurn1Users: link.guestTurn1Users, guestTurn2Users: link.guestTurn2Users,
        guestTurn3Users: link.guestTurn3Users, claimedUsers: link.claimedUsers, registeredUsers: link.registeredUsers, syncedAt: link.syncedAt,
      })),
    };
  }
  if ("kind" in output && output.kind === "pack_action") {
    return { kind: output.kind, count: output.changes.length, changes: output.changes.slice(0, 20) };
  }
  if ("assets" in output) {
    return { id: output.id, title: output.title, status: output.status, visualStyle: output.visualStyle, link: output.link.targetUrl };
  }
  return output;
}

function businessTool<K extends ToolName>(
  turn: CampaignTurn,
  name: K,
  description: string,
  execute: (input: ToolInputs[K], signal?: AbortSignal) => Promise<ToolOutputs[K]>,
  resultForModel: (output: ToolOutputs[K]) => unknown = modelResult,
) {
  const { $schema: _schema, ...jsonSchema } = z.toJSONSchema(toolInputs[name], { target: "draft-07", io: "input" });
  return defineTool({
    name, label: toolLabels[name], description,
    parameters: Type.Unsafe<ToolInputs[K]>(jsonSchema),
    async execute(_id, rawInput, signal) {
      turn.clearToolFailure();
      try {
        turn.options.signal.throwIfAborted();
        const parsed = toolInputs[name].safeParse(rawInput);
        if (!parsed.success) {
          if (name === "folio_get_episode_hooks") {
            throw new OpsError("缺少有效的作品或章节标识，请先用 @ 选择剧集");
          }
          if (name === "render_slide2_chat") {
            const fields = parsed.error.issues.map(issue => issue.path[0]);
            if (fields.includes("title")) throw new OpsError("标题须为一行且最多 20 字，请只修订标题并重试图 2");
            if (fields.includes("copyBody")) throw new OpsError("正文须为1 至 4 句且最多 90 字，不含深链。文末可另附最多 5 个 #话题，用空格分隔。请只修订配文并重试图 2");
          }
          throw new OpsError("工具参数无效，请检查范围和必填字段");
        }
        const result = await execute(parsed.data as ToolInputs[K], signal);
        const details = await resultForModel(result);
        return { details, content: [{ type: "text", text: JSON.stringify(details) }] };
      } catch (error) {
        throw new Error(turn.failed(error));
      }
    },
  });
}

export const folioOpsExtension = (turn: CampaignTurn): ExtensionFactory => pi => {
  pi.registerTool(businessTool(turn, "folio_get_episode_hooks",
    "读取当集人物、剧情钩子、冲突、开场问题和可选海报参考图。使用真实的作品和章节标识。",
    (input, signal) => turn.getHooks(input, signal),
    async hooks => ({ ...hooks, coverReferences: await turn.referenceChoices(hooks.workSlug) })));
  pi.registerTool(businessTool(turn, "generate_creative_meme",
    "先读剧情。original、scene、free 使用无字竖图，系统处理参考图与排版，勿传 referenceImages。其他构图用双引号标出最多18字标题，需要时可选历史封面。成功后调用 render_slide2_chat 保存草稿。",
    (input, signal) => turn.generate(input, signal)));
  pi.registerTool(businessTool(turn, "edit_creative_meme",
    "使用本轮选定的模型生态和构图精修当前封面，保存为派生草稿。assetId 用当前包图 1 的 UUID。original、scene、free 由系统提供底图与参考。其他模式当前封面自动作为首张图，仅在需要时从 coverReferences 选最多 3 个其他 assetId 填入 referenceImages。",
    (input, signal) => turn.edit(input, signal)));
  pi.registerTool(businessTool(turn, "render_slide2_chat",
    "把新海报、真实角色试聊、配文和独立追踪深链保存为草稿。使用已读取的角色。followUp 可顺着本集细节帮读者再逗一句。标题一行且不超过 20 字，正文1 至 4 句且不超过 90 字。文末可另附最多 5 个用空格分隔的 #话题。",
    (input, signal) => turn.render(input, signal)));
  pi.registerTool(businessTool(turn, "manage_packs",
    "query 按作品、状态、构图、渠道等条件查图文包。insights 查询真实转化漏斗。preview 需要编辑明确要求定稿、登记发布或归档，返回待确认方案。登记发布需要选中图文包并提供实际帖子链接。查询全部记录可用空对象筛选。",
    (input, signal) => turn.manage(input, signal)));
};
