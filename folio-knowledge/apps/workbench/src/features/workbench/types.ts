/**
 * Folio AI 数据工作台 —— 领域类型。
 * 与规格书 v1.0 §4.4 / §5.5 / §6.4 / §7.4 / §8.1 对齐。
 * 当前由 fixtures 数据层提供（见 data/），后端接入时以真实 API schema 替换。
 */
import type { StreamToken } from "@/components/ai/StreamingText";
import type { ThinkingStep } from "@/components/ai/ThinkingState";

// —— 决策收件箱 ——
export type RiskLevel = "L1" | "L2" | "L3";

export type DecisionStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "snoozed"
  | "expired";

export interface DecisionItem {
  id: string;
  title: string;
  description?: string;
  status: DecisionStatus;
  risk_level: RiskLevel;
  action_type: string;
  proposal: Record<string, unknown>;
  expected_revision?: number;
  confidence?: number;
  affected_works: number;
  affected_entities?: number;
  affected_records?: number;
  evidence_count: number;
  rollback_available: boolean;
  rollback_summary?: string;
  created_at: string;
  expires_at?: string;
  /** AI 评估（Assessment tab） */
  assessment?: string;
  /** 字段级 Diff（Impact tab） */
  diff?: DiffEntry[];
  /** 关联对象 */
  work_id?: string;
  run_id?: string;
  /** 驳回理由 / 审批备注（本地状态机写入） */
  resolution_note?: string;
}

export interface DiffEntry {
  field: string;
  kind: "add" | "del" | "mod";
  before?: string;
  after?: string;
}

// —— 作品知识 ——
export interface WorkKnowledgeSummary {
  work_id: string;
  title: string;
  original_title?: string;
  cover_url?: string;
  work_type?: string;
  release_year?: number;
  publication_status?: string;
  verified_entity_count?: number;
  character_count?: number;
  chapter_count?: number;
  event_count?: number;
  relation_count?: number;
  /** 0-1；未知分母时为 undefined（展示 N/A） */
  coverage?: number;
  coverage_status?: string;
  gap_count?: number;
  quality_issue_count?: number;
  maturity_level?: "seed" | "growing" | "established" | "reference";
  updated_at?: string;
  /** 当前发布版可测检查项完成率（0-1），草稿/缺分母时 null；与 coverage（可读集数口径）分开 */
  completeness?: number | null;
  /** 后端原始画像块（契约 §11）：完整度/已验证实体/缺口 */
  workbench_profile?: {
    completeness: number | null;
    verified_entity_count: number | null;
    gap_count: number | null;
  } | null;
}

/** GET /stats/overview（契约 §11） */
export interface OverviewStats {
  published_versions: number | null;
  verified_items: number | null;
  open_gaps: number | null;
  quality_issues: number | null;
  avg_completeness?: number | null; // 全部已发布作品完整度均值（第二批 #14）
  as_of: string;
}

/** GET /stats/knowledge-delta（第二批 #10）——按作品的当日知识增量 */
export interface KnowledgeDeltaRow {
  work_id: string;
  title: string;
  new_verified_items: number | null;
  by_kind?: { character?: number; chapter?: number; scene?: number; relation?: number };
  source_run_ids?: string[];
}

/** GET /runs/stats（契约 §11） */
export interface RunsStats {
  from: string;
  to: string;
  completed: number | null;
  failed: number | null;
  cancelled: number | null;
  success_rate: number | null;
  total_cost: number | null;
  currency: string | null;
}

/** GET /trends（契约 §11）：点按北京时间日界线升序，缺快照时 value 为 null */
export interface TrendSeries {
  points: Array<{ time: string; value: number | null }>;
}

/** GET /artifacts/:type/:ref（契约 §11.3）：Agent 聚合结果集快照 */
export type ArtifactResult =
  | { type: "works-table"; rows: WorkKnowledgeSummary[]; total: number }
  | {
      type: "coverage-matrix";
      rows: Array<WorkKnowledgeSummary & {
        dimensions: Array<{
          key: string;
          completed_required_items: number | null;
          applicable_required_items: number | null;
          completeness: number | null;
        }>;
      }>;
      total: number;
    }
  | { type: "metric-comparison"; metrics: Briefing["metrics"]; as_of: string }
  | {
      type: "cost-breakdown";
      run: AgentRunSummary;
      items: Array<{
        call_id: string;
        started_at: string;
        model: string;
        input_tokens: number | null;
        output_tokens: number | null;
        cost_usd: number | null;
        currency: string | null;
      }>;
    };

export interface WorkGap {
  id: string;
  kind:
    | "missing_entity"
    | "weak_evidence"
    | "incomplete_relation"
    | "timeline_anomaly"
    | "missing_image"
    | "source_conflict"
    | "episode_range";
  label: string;
  detail: string;
  detail_human?: string;
  count?: number;
  severity: "high" | "mid" | "low";
}

export interface WorkRecommendation {
  id: string;
  action: string;
  rationale: string;
  estimated_cost?: number;
  currency?: string;
}

// —— 执行记录 ——
export type RunStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "waiting_approval";

export interface AgentRunSummary {
  run_id: string;
  task_name: string;
  task_type: string;
  status: RunStatus;
  started_at?: string;
  finished_at?: string;
  duration_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost?: number;
  currency?: string;
  tool_count?: number;
  related_work_id?: string;
  related_decision_id?: string;
  result_summary?: string;
  error_summary?: string;
}

export interface AgentRunEvent {
  event_id: string;
  run_id: string;
  sequence: number;
  type: "thinking" | "tool_call" | "tool_result" | "decision" | "error" | "note";
  timestamp: string;
  tool_name?: string;
  status?: "ok" | "failed" | "retrying";
  summary?: string;
  duration_ms?: number;
  artifact_refs?: string[];
}

// —— 知识计划（Plan Artifact） ——
export interface KnowledgePlan {
  plan_id: string;
  title: string;
  status:
    | "draft"
    | "pending_approval"
    | "approved"
    | "running"
    | "completed"
    | "cancelled";
  objective: string;
  target_work_ids: string[];
  estimated_cost?: number;
  currency?: string;
  milestones: Array<{ title: string; due_at?: string; status: string }>;
  tasks: Array<{
    task_id: string;
    title: string;
    priority: "high" | "mid" | "low";
    estimated_cost?: number;
    status: string;
    dependencies?: string[];
  }>;
  expected_revision?: number;
}

// —— 今日简报 ——
export interface BriefingMetric {
  key: string;
  label: string;
  value: number | null; // null → N/A（不展示虚假的 0）
  unit?: string;
  delta?: string;
  deltaGood?: boolean;
  note: string; // 口径说明（强制）
  drillTo?: { page: PageId; params?: Record<string, string> };
}

export interface RiskNotice {
  id: string;
  level: "high" | "mid" | "low";
  title: string;
  detail: string; // 真实失败原因（如源站超时），后端直出
  decision_id?: string;
  occurrences?: number; // 同源失败次数（服务端聚合口径）
  error_summary?: string;
}

export interface RecommendedAction {
  id: string;
  title: string;
  rationale: string;
  /** 需要审批时给出关联决策 */
  decision_id?: string;
  /** 直接在对话中创建的意图 */
  intent: string;
  /** 依据证据 id 列表（GET /evidence 记录 ID，契约 §11.2） */
  evidence_refs?: string[];
}

export interface Briefing {
  generated_at: string; // 数据生成时间
  data_until: string; // 数据截止时间
  summary_tokens: string[]; // executive summary（流式词序列）
  metrics: BriefingMetric[];
  risks: RiskNotice[];
  actions: RecommendedAction[];
  execution?: BriefingExecution; // 服务端当日执行摘要（第二批 #12）
}

/** GET /briefing.execution —— 当日执行按类型×状态分组（服务端口径，北京时） */
export interface BriefingExecution {
  total: number | null;
  by_type: { task_type: string; total: number; by_status: Record<string, number> }[];
}

// —— 证据 ——
export interface EvidenceItem {
  id: string;
  kind: "query" | "api" | "source" | "file" | "receipt";
  title: string;
  detail: string;
  ref?: string; // run_id / decision_id / work_id
  timestamp?: string;
}

// —— 页面 / 路由 / 上下文 ——
export type PageId = "today" | "inbox" | "knowledge" | "activity" | "chat";

export interface RouteState {
  page: PageId;
  params: Record<string, string>;
}

export type ContextScope = "global" | "work" | "task" | "decision";

export interface ContextTag {
  id: string;
  label: string;
  value: string;
  removable: boolean;
}

// —— 会话 ——
export interface ChatArtifact {
  type:
    | "works-table"
    | "plan"
    | "metric-comparison"
    | "approval"
    | "coverage-matrix"
    | "cost-breakdown";
  /** fixture key，渲染时取数 */
  ref: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  text?: string;
  /** agent 脚本（mock agent 编排数据源） */
  scriptId?: string;
  /** 关联决策（approval artifact） */
  decision_id?: string;
  done: boolean;
  /** real 模式：SSE 事件流累积的编排状态（替代 scriptId） */
  live?: AgentLiveState;
}

/** real 模式：POST /agent/runs SSE 事件在消息上的落盘形态 */
export interface AgentLiveState {
  thinking: ThinkingStep[];
  tools: Array<{ id: string; name: string; label: string; ok: boolean }>;
  tokens: StreamToken[];
  artifacts: ChatArtifact[];
  followUps: string[];
  runId?: string;
  error?: string;
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  messages: ChatMessage[];
}
