import type { Task } from "./discovery";

export const lanes = {
  tracking: "新集跟踪",
  catalogue: "已有内容",
  archive: "历史补录",
  extra: "非正片",
  waiting: "等待排期",
  original: "站内原创",
};

export type Lane = keyof typeof lanes;

// Routing never supplies proof of a domestic release or overrides an editor.
export function routeReview(task: Task): Lane | undefined {
  if (task.automationError || task.status !== "review" || task.assignee || task.airedAt) return;
  if (task.kind === "mapping" && task.work === "tidepost" && !task.externalWorkId &&
      task.reason === "活跃作品尚未绑定可核实的 Bangumi 条目") return "original";
  if (task.kind !== "episode" || !task.work || !task.externalEpisodeId) return;
  switch (task.reason) {
    case "特别篇、总集篇或集号不明确":
      return task.nonRegular ? "extra" : undefined;
    case "来源显示延期或取消，需重新核对":
    case "最新来源显示本集尚未播出":
      return "waiting";
    case "有国内平台排期，尚缺本集已播凭据":
    case "暂缺国内分集播出凭据":
      if (!task.episode || !task.chapter) return;
      if (task.hasCatalogueCopy) return "catalogue";
      return task.historical ? "archive" : "tracking";
  }
}

export function guidance(task: Task) {
  if (task.automationError) return task.automationError;
  const lane = routeReview(task);
  if (lane === "original") return "站内原创，跳过外部分集绑定";
  if (lane === "extra") return "来源标明非正片，单独保留，不占用正片集号";
  if (lane === "waiting") return "自动复查排期变更，暂缓更新";
  if (lane === "catalogue") return "已有站内内容，避免重复建稿，继续核对国内播出凭据";
  if (lane === "archive") return "首播已超过一年，归入历史补录，继续核对国内播出凭据";
  if (lane === "tracking") return "按日本播出进度自动制作，国内分集凭据另行跟踪";
  if (task.kind === "mapping") return "建议核对季度后绑定，或保留未绑定状态";
  if (task.status === "review") return task.episode
    ? "建议核对冲突来源后采用可信凭据，或暂缓更新"
    : "建议先核对正片编号，无法确定时保留待查";
}
