/**
 * mockAgent —— 本地模拟 agent（后端 agent 接入前的对话编排数据源）。
 * 输入用户意图 → 输出一段完整脚本：thinking / tools / tokens / artifacts / followUps，
 * 由 ChatPage 交给 AgentMessage 编排播放。脚本即数据，便于后续替换为真实 SSE 事件流。
 */
import type { StreamToken } from "@/components/ai/StreamingText";
import type { ThinkingStep } from "@/components/ai/ThinkingState";
import type { ChatArtifact } from "../types";

export interface AgentScript {
  id: string;
  thinking: ThinkingStep[];
  tools: Array<{ name: string; label: string; ok: boolean }>;
  tokens: StreamToken[];
  artifacts: ChatArtifact[];
  followUps: string[];
}

const t = (text: string): StreamToken[] =>
  text.split(/(?<=，|。|：|；|、|\s)/).map((s) => ({ t: s }));

const SCRIPTS: Array<{ match: RegExp; build: () => AgentScript }> = [
  {
    // 全库知识审计 / 优先补全
    match: /覆盖|补全|优先|审计|audit/i,
    build: () => ({
      id: "audit-coverage",
      thinking: [
        { id: "s1", label: "读取全库作品统计", detail: "24 部活跃作品 / 17 个已发布版本" },
        { id: "s2", label: "计算知识覆盖与缺口密度", detail: "coverage × gap_count 加权" },
        { id: "s3", label: "按投入产出比排序", detail: "优先高播出热度 × 低覆盖率" },
      ],
      tools: [
        { name: "works.query_coverage", label: "查询全库作品覆盖（24 行）", ok: true },
        { name: "gaps.aggregate", label: "聚合知识缺口（412 项）", ok: true },
        { name: "rank.by_priority", label: "生成优先级排序", ok: true },
      ],
      tokens: t(
        "全库 24 部活跃作品中，5 部 coverage 低于 50%。按「播出热度 × 缺口密度 ÷ 预计成本」排序，最值得优先补全的是：葬送的芙莉莲 第二季（31%，本周播出 EP05）、鬼灭之刃 无限城篇（28%）、药屋少女的呢喃 第三季（12%）。前 20 部完整排名已生成为数据表，其中前 3 部预计投入 $11.2 即可关闭 60% 的高严重度缺口。",
      ),
      artifacts: [{ type: "works-table", ref: "priority-top" }],
      followUps: [
        "为前 3 部制定本周补全计划",
        "查看芙莉莲第二季的具体缺口",
        "导出这 20 部作品清单",
      ],
    }),
  },
  {
    // 数据源异常诊断
    match: /失败|诊断|429|bangumi|异常/i,
    build: () => ({
      id: "diagnose-bangumi",
      thinking: [
        { id: "s1", label: "定位最近的同步 Run", detail: "r-2638 · 今日 06:00" },
        { id: "s2", label: "比对历史 HTTP 状态分布", detail: "近 7 天 429 集中在 06:00 窗口" },
        { id: "s3", label: "检查出口配额与版本探测记录" },
      ],
      tools: [
        { name: "runs.find", label: "查询最近同步记录（r-2638）", ok: true },
        { name: "sync.http_status_hist", label: "近 7 天状态码分布", ok: true },
        { name: "net.egress_quota", label: "查询出口配额占用", ok: true },
      ],
      tokens: t(
        "诊断结论：429 并非 Bangumi 账号封禁。证据有三：其一，失败全部集中在北京时间 06:00 窗口，与共享出口 IP 的整点配额重置周期吻合；其二，同一凭据在 14:00 窗口手动重放成功；其三，配额查询显示 05:58-06:04 期间出口另有 3 个批量任务并发。建议将同步窗口偏移至 06:20，或为该任务绑定独立出口。按你的要求，本次只诊断，未修改任何配置。",
      ),
      artifacts: [{ type: "cost-breakdown", ref: "sync-window" }],
      followUps: ["把同步窗口改到 06:20（需审批）", "查看 r-2638 完整执行记录", "对比近 30 天的失败率趋势"],
    }),
  },
  {
    // 制定计划
    match: /计划|预算|plan|本周/i,
    build: () => ({
      id: "make-plan",
      thinking: [
        { id: "s1", label: "读取目标作品知识缺口", detail: "芙莉莲 S2：34 项缺口" },
        { id: "s2", label: "查询任务能力与排期", detail: "EP05 播出：11-29" },
        { id: "s3", label: "估算成本并生成里程碑", detail: "预算约束 $8.00" },
      ],
      tools: [
        { name: "gaps.detect", label: "检测芙莉莲 S2 缺口（34 项）", ok: true },
        { name: "cost.estimate", label: "按任务类型估算成本", ok: true },
        { name: "plan.compose", label: "生成计划草稿 p-2026w48-frieren", ok: true },
      ],
      tokens: t(
        "已生成计划草稿：目标是在 11-29 EP05 播出前完成 EP01-EP04 补全，覆盖率从 31% 提升到 65% 以上。计划包含 5 个任务、3 个里程碑，预计总成本 $7.60，在你的 $8 预算内。事件抽取是其余任务的前置依赖，建议优先启动。你可以在下方直接修改任务或预算，确认后我会提交审批。",
      ),
      artifacts: [{ type: "plan", ref: "p-2026w48-frieren" }],
      followUps: ["批准这个计划", "把预算压到 5 美元以内", "解释 t-5 预检的具体内容"],
    }),
  },
  {
    // 批准 / 审批
    match: /批准|同意|approve/i,
    build: () => ({
      id: "approve-plan",
      thinking: [
        { id: "s1", label: "确认引用对象", detail: "p-2026w48-frieren · revision 1" },
        { id: "s2", label: "检查风险等级与权限", detail: "L2：预算 > $5 需确认" },
      ],
      tools: [{ name: "plan.check_revision", label: "版本检查 revision 1 ✓", ok: true }],
      tokens: t(
        "该计划预算 $7.60，命中 L2 风险策略（预算超过 $5）。请确认以下变更范围后提交，提交后将创建执行任务并返回回执。",
      ),
      artifacts: [{ type: "approval", ref: "plan-p-2026w48-frieren" }],
      followUps: ["查看计划的任务依赖图", "改为手动逐任务确认"],
    }),
  },
  {
    // 默认：分析回答
    match: /.*/,
    build: () => ({
      id: "generic-analysis",
      thinking: [
        { id: "s1", label: "解析意图与当前上下文", detail: "全局范围" },
        { id: "s2", label: "检索相关知识与证据" },
      ],
      tools: [
        { name: "knowledge.search", label: "全库检索（语义 + 结构化）", ok: true },
        { name: "evidence.collect", label: "收集引用证据", ok: true },
      ],
      tokens: t(
        "已基于当前上下文完成检索。全库共 24 部活跃作品、2,268 个已验证知识项；过去 24 小时新增 66 个验证实体与 130 条关系，无未处理的高危异常。如果你需要更精确的结论，可以指定作品、时间范围或任务类型，我会自动携带当前页面上下文继续分析。",
      ),
      artifacts: [{ type: "metric-comparison", ref: "library-24h" }],
      followUps: ["评估全库知识覆盖", "查看今天的待决事项", "分析知识增长趋势"],
    }),
  },
];

export function pickScript(input: string): AgentScript {
  const hit = SCRIPTS.find((s) => s.match.test(input));
  return (hit ?? SCRIPTS[SCRIPTS.length - 1]).build();
}

const SCRIPT_BY_ID = new Map(
  SCRIPTS.map((s) => {
    const built = s.build();
    return [built.id, built] as const;
  }),
);

/** 会话回放/持久化恢复：按 scriptId 取回脚本（ChatMessage.scriptId → AgentScript） */
export function scriptById(id: string): AgentScript | null {
  return SCRIPT_BY_ID.get(id) ?? null;
}

/** 快捷命令（/audit /compare /plan /inspect /explain /replay）→ 意图文本 */
export const SLASH_COMMANDS = [
  { name: "audit", description: "执行数据或知识审计", intent: "评估目前作品库的知识覆盖情况，找出最值得优先补全的 20 部作品" },
  { name: "compare", description: "比较数据或知识版本", intent: "比较药屋少女的呢喃 v13 与 v14 两个知识版本的变化" },
  { name: "plan", description: "生成执行计划", intent: "为葬送的芙莉莲第二季制定本周知识补全计划，预算控制在 8 美元内" },
  { name: "inspect", description: "查看对象详情", intent: "查看葬送的芙莉莲 第二季的作品详情与知识缺口" },
  { name: "explain", description: "解释异常或结论", intent: "诊断 Bangumi 同步连续 429 的原因，先不要改配置" },
  { name: "replay", description: "回放执行记录", intent: "回放 r-2624「胆大党」知识抽取的执行过程" },
];
