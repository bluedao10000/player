const advice = {
  editor: ["文稿审核", "对照原始剧情核实下方审稿意见。资料足够时重新制作，证据不足时暂缓。"],
  schema: ["格式校验", "检查生成结果的必填字段、长度和结构。重新制作后仍失败时，核对输出模板。"],
  visual: ["视觉审核", "按下方审图意见核对人物、场景和安全要求，确认参考图正确后再重新制作。"],
  reference: ["参考图", "核对作品主视觉或角色参考图，确认能读取后再重新制作。"],
  "bad frame": ["画面裁切", "检查原图尺寸、黑边和裁切范围，确认主体完整后再重新制作。"],
  source: ["章节资料", "核对作品和分集映射、发布日期与原文可用性，资料恢复后再处理。"],
  other: ["其他问题", "查看下方错误和最近执行记录，确认原因后重试或暂缓。"],
} as const;

export function decisionAdvice(issue?: string | null) {
  const code = issue?.split(":", 1)[0].trim() ?? "";
  if (code.startsWith("source-") || code === "catalogue") return advice.source;
  return Object.hasOwn(advice, code) ? advice[code as keyof typeof advice] : advice.other;
}

export function decisionSummary(rows: { stage: string; issue?: string | null }[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.stage !== "decision") continue;
    const [label] = decisionAdvice(row.issue);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts, ([label, n]) => label + " " + n + " 项").join("、");
}
