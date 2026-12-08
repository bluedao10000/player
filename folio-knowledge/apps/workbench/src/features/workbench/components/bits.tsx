/** 共享小件：页头、状态 pill、风险徽章、时间/金额格式化。 */
import type { ReactNode } from "react";
import type { RiskLevel, RunStatus, DecisionStatus } from "../types";

export function PageHead({
  title,
  sub,
  actions,
}: {
  title: string;
  sub?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="wb-page-head">
      <div className="wb-page-title">{title}</div>
      {sub && <div className="wb-page-sub">{sub}</div>}
      {actions && <div className="wb-page-actions">{actions}</div>}
    </div>
  );
}

type Tone = "green" | "orange" | "red" | "blue" | "info" | "neutral";

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="wb-pill" data-tone={tone}>
      {children}
    </span>
  );
}

export const RISK_TONE: Record<RiskLevel, Tone> = {
  L1: "info",
  L2: "orange",
  L3: "red",
};

export const RISK_LABEL: Record<RiskLevel, string> = {
  L1: "L1 低风险",
  L2: "L2 中风险",
  L3: "L3 高风险",
};

export const RUN_STATUS: Record<RunStatus, { tone: Tone; label: string }> = {
  queued: { tone: "neutral", label: "排队中" },
  running: { tone: "blue", label: "运行中" },
  completed: { tone: "green", label: "已完成" },
  failed: { tone: "red", label: "失败" },
  cancelled: { tone: "neutral", label: "已取消" },
  waiting_approval: { tone: "orange", label: "待审批" },
};

/** 执行类型中文标签（任务分类展示用） */
export const TASK_TYPE_LABELS: Record<string, string> = {
  source_sync: "来源同步",
  quality_scan: "质量扫描",
  "agent.chat": "AI 对话",
  research: "知识研究",
  media_generate: "媒体生成",
  media_review: "媒体审核",
  media_reference: "媒体引用",
  acceptance: "验收",
  configuration: "配置",
};

export const DECISION_STATUS: Record<DecisionStatus, { tone: Tone; label: string }> = {
  pending: { tone: "orange", label: "待处理" },
  approved: { tone: "green", label: "已批准" },
  rejected: { tone: "red", label: "已驳回" },
  snoozed: { tone: "neutral", label: "稍后处理" },
  expired: { tone: "neutral", label: "已过期" },
};

/** 北京时间显示（规格书 §1.5：区分数据生成/截止/刷新时间） */
export function fmtTime(iso?: string, withDate = false): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getMonth() + 1}-${p(d.getDate())}`;
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return withDate ? `${date} ${time}` : time;
}

export function fmtMoney(v?: number, currency = "USD"): string {
  if (v == null) return "—";
  return currency === "USD" ? `$${v.toFixed(2)}` : `${v.toFixed(2)} ${currency}`;
}

export function fmtDuration(ms?: number): string {
  if (ms == null) return "—";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  return `${(ms / 60_000).toFixed(1)}min`;
}

export function fmtTokens(n?: number): string {
  if (n == null) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
