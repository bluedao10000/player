/**
 * api —— 数据访问层。
 *
 * 双模式（见 data/client.ts）：
 * - mock：fixtures 内存实现，异步化并带模拟延迟，页面始终按
 *   Loading/Error/Empty 状态编写；
 * - real：真实后端（VITE_API_MODE=real），端点与 docs/api-contract.md 一一对应。
 *
 * 两种模式返回完全相同的领域类型，组件零改动。
 */
import { ApiError, apiGet, apiPost, isMockApi, qs } from "./client";
import {
  BRIEFING,
  DECISIONS,
  EVIDENCE,
  PLAN,
  RUN_EVENTS,
  RUNS,
  TREND_COST,
  TREND_KNOWLEDGE,
  WORKS,
  WORK_GAPS,
  WORK_RECS,
} from "./fixtures";
import type {
  KnowledgeDeltaRow,
  AgentRunEvent,
  AgentRunSummary,
  ArtifactResult,
  Briefing,
  DecisionItem,
  EvidenceItem,
  KnowledgePlan,
  OverviewStats,
  RiskLevel,
  RunsStats,
  TrendSeries,
  WorkGap,
  WorkKnowledgeSummary,
  WorkRecommendation,
} from "../types";

const latency = (ms = 260) => new Promise((r) => setTimeout(r, ms));

/** 前端筛选值 all = 不过滤（契约只接受枚举值，all 不下发） */
const norm = (v?: string) => (v && v !== "all" ? v : undefined);

/**
 * real 模式作品行归一化（契约 §11）：workbench_profile 提升为顶层字段，
 * 表格/详情直接读顶层，画像块保留原样。
 */
const normalizeWork = (w: WorkKnowledgeSummary): WorkKnowledgeSummary => {
  const p = w.workbench_profile;
  if (!p) return w;
  return {
    ...w,
    completeness: p.completeness ?? null,
    verified_entity_count: w.verified_entity_count ?? p.verified_entity_count ?? undefined,
    gap_count: w.gap_count ?? p.gap_count ?? undefined,
  };
};

/** 决策的本地可变副本（审批状态机在内存中演进；real 模式由服务端驱动） */
const decisionStore = new Map<string, DecisionItem>(
  DECISIONS.map((d) => [d.id, { ...d }]),
);

/** GET /briefing —— 今日简报 */
export async function fetchBriefing(): Promise<Briefing> {
  if (!isMockApi) return apiGet("/briefing");
  await latency();
  return BRIEFING;
}

/** GET /decisions —— 决策队列 */
export async function fetchDecisions(filter?: {
  status?: string;
  risk?: RiskLevel;
}): Promise<DecisionItem[]> {
  if (!isMockApi) {
    return apiGet(`/decisions${qs({ status: norm(filter?.status), risk: filter?.risk })}`);
  }
  await latency();
  let list = [...decisionStore.values()];
  if (filter?.status && filter.status !== "all") {
    list = list.filter((d) => d.status === filter.status);
  }
  if (filter?.risk) {
    list = list.filter((d) => d.risk_level === filter.risk);
  }
  return list.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** GET /decisions/:id —— 决策详情 */
export async function fetchDecision(id: string): Promise<DecisionItem | null> {
  if (!isMockApi) return apiGet(`/decisions/${encodeURIComponent(id)}`);
  await latency(120);
  return decisionStore.get(id) ?? null;
}

/**
 * POST /decisions/:id/resolve —— 审批动作（approve / reject / snooze）。
 * 乐观锁：expected_revision 不匹配时后端返回 409 revision_conflict，
 * 此处统一映射为 { ok: false, conflict: true }，组件不感知 HTTP 细节。
 */
export async function resolveDecision(
  id: string,
  action: "approve" | "reject" | "snooze",
  note?: string,
  expectedRevision?: number,
): Promise<{ ok: boolean; conflict?: boolean; item?: DecisionItem }> {
  if (!isMockApi) {
    try {
      const item = await apiPost<DecisionItem>(
        `/decisions/${encodeURIComponent(id)}/resolve`,
        { action, note, expected_revision: expectedRevision },
      );
      return { ok: true, item };
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.isRevisionConflict) return { ok: false, conflict: true };
        if (e.status === 404 || e.status === 410) return { ok: false };
      }
      throw e;
    }
  }
  await latency(500);
  const item = decisionStore.get(id);
  if (!item) return { ok: false };
  // revision 检查（模拟后端 409）
  if (
    expectedRevision != null &&
    item.expected_revision != null &&
    expectedRevision !== item.expected_revision
  ) {
    return { ok: false, conflict: true };
  }
  item.status =
    action === "approve" ? "approved" : action === "reject" ? "rejected" : "snoozed";
  item.resolution_note = note;
  if (action === "approve") item.run_id = "r-" + (2642 + Math.floor(Math.random() * 40));
  decisionStore.set(id, item);
  return { ok: true, item: { ...item } };
}

/** GET /works —— 作品知识列表（搜索/筛选/排序/分页） */
export async function fetchWorks(query?: {
  search?: string;
  type?: string;
  status?: string;
  sort?: "gap" | "updated" | "coverage";
  page?: number;
  pageSize?: number;
  processed?: boolean; // 契约 §4：true 时只返回 verified_entity_count>0 的作品
}): Promise<{ rows: WorkKnowledgeSummary[]; total: number }> {
  if (!isMockApi) {
    const r = await apiGet<{ rows: WorkKnowledgeSummary[]; total: number }>(
      `/works${qs({
        search: query?.search,
        type: norm(query?.type),
        status: norm(query?.status),
        sort: query?.sort,
        page: query?.page,
        page_size: query?.pageSize,
        processed: query?.processed ? "true" : undefined,
      })}`,
    );
    return { rows: r.rows.map(normalizeWork), total: r.total };
  }
  await latency();
  let list = [...WORKS];
  if (query?.search) {
    const q = query.search.toLowerCase();
    list = list.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        w.original_title?.toLowerCase().includes(q),
    );
  }
  if (query?.type && query.type !== "all") list = list.filter((w) => w.work_type === query.type);
  if (query?.status && query.status !== "all")
    list = list.filter((w) => w.publication_status === query.status);
  const sort = query?.sort ?? "updated";
  list.sort((a, b) => {
    if (sort === "gap") return (b.gap_count ?? 0) - (a.gap_count ?? 0);
    if (sort === "coverage") return (a.coverage ?? 2) - (b.coverage ?? 2);
    return (b.updated_at ?? "").localeCompare(a.updated_at ?? "");
  });
  const page = query?.page ?? 0;
  const size = query?.pageSize ?? 10;
  return { rows: list.slice(page * size, (page + 1) * size), total: list.length };
}

/** GET /works/:id —— 作品知识详情 */
export async function fetchWork(id: string): Promise<WorkKnowledgeSummary | null> {
  if (!isMockApi) {
    const w = await apiGet<WorkKnowledgeSummary>(`/works/${encodeURIComponent(id)}`);
    return w ? normalizeWork(w) : null;
  }
  await latency(120);
  return WORKS.find((w) => w.work_id === id) ?? null;
}

/** GET /works/:id/gaps —— 作品知识缺口 */
export async function fetchWorkGaps(id: string): Promise<WorkGap[]> {
  if (!isMockApi) return apiGet(`/works/${encodeURIComponent(id)}/gaps`);
  await latency(160);
  return WORK_GAPS[id] ?? WORK_GAPS.default;
}

/** GET /works/:id/recommendations —— AI 补全建议 */
export async function fetchWorkRecs(id: string): Promise<WorkRecommendation[]> {
  if (!isMockApi) return apiGet(`/works/${encodeURIComponent(id)}/recommendations`);
  await latency(160);
  return WORK_RECS[id] ?? WORK_RECS.default;
}

/** GET /runs —— 执行记录列表 */
export async function fetchRuns(filter?: {
  status?: string;
}): Promise<AgentRunSummary[]> {
  if (!isMockApi) return apiGet(`/runs${qs({ status: norm(filter?.status) })}`);
  await latency();
  let list = [...RUNS];
  if (filter?.status && filter.status !== "all") {
    list = list.filter((r) => r.status === filter.status);
  }
  return list.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
}

/** GET /runs/:id —— 执行记录详情 */
export async function fetchRun(id: string): Promise<AgentRunSummary | null> {
  if (!isMockApi) return apiGet(`/runs/${encodeURIComponent(id)}`);
  await latency(120);
  return RUNS.find((r) => r.run_id === id) ?? null;
}

/** GET /runs/:id/events —— 执行事件流（按 sequence 升序） */
export async function fetchRunEvents(id: string): Promise<AgentRunEvent[]> {
  if (!isMockApi) return apiGet(`/runs/${encodeURIComponent(id)}/events`);
  await latency(160);
  return (RUN_EVENTS[id] ?? []).slice().sort((a, b) => a.sequence - b.sequence);
}

/** GET /evidence —— 证据列表（Context Panel / Drawer） */
export async function fetchEvidence(): Promise<EvidenceItem[]> {
  if (!isMockApi) return apiGet("/evidence");
  await latency(120);
  return EVIDENCE;
}

/** GET /plans/:id —— 知识计划（Plan artifact 按 ref 取数） */
export async function fetchPlan(id: string): Promise<KnowledgePlan | null> {
  if (!isMockApi) return apiGet(`/plans/${encodeURIComponent(id)}`);
  await latency(120);
  return PLAN.plan_id === id ? PLAN : null;
}

/**
 * 作品标题速查（同步）。
 * mock 模式读 fixtures；real 模式依赖列表/详情接口已加载的缓存，
 * 未命中时返回 undefined，组件按 "—" 展示（后端可在 run 上内嵌 related_work_title 优化）。
 */
export const workTitle = (id?: string) =>
  WORKS.find((w) => w.work_id === id)?.title;

/* —— 契约 §11：工作台联调补充端点 —— */

/** GET /stats/overview —— 知识库概览四格 */
export async function fetchOverviewStats(): Promise<OverviewStats> {
  if (!isMockApi) return apiGet("/stats/overview");
  await latency(120);
  return {
    published_versions: WORKS.filter((w) => w.publication_status === "published").length,
    verified_items: WORKS.reduce((s, w) => s + (w.verified_entity_count ?? 0), 0),
    open_gaps: WORKS.reduce((s, w) => s + (w.gap_count ?? 0), 0),
    quality_issues: WORKS.reduce((s, w) => s + (w.quality_issue_count ?? 0), 0),
    as_of: BRIEFING.generated_at,
  };
}

/** GET /stats/knowledge-delta?date=YYYY-MM-DD（第二批 #10）——按作品的当日知识增量 */
export async function fetchKnowledgeDelta(date?: string): Promise<KnowledgeDeltaRow[]> {
  if (!isMockApi) {
    const d = await apiGet(`/stats/knowledge-delta${qs({ date: norm(date) })}`);
    return (d as { rows?: KnowledgeDeltaRow[] }).rows ?? [];
  }
  await latency(120);
  return [];
}

/** GET /runs/stats?from&to —— 执行记录聚合统计（缺省最近 7 天，由服务端口径） */
export async function fetchRunsStats(params?: { from?: string; to?: string }): Promise<RunsStats> {
  if (!isMockApi) return apiGet(`/runs/stats${qs({ from: params?.from, to: params?.to })}`);
  await latency(120);
  const completed = RUNS.filter((r) => r.status === "completed").length;
  const failed = RUNS.filter((r) => r.status === "failed").length;
  const cancelled = RUNS.filter((r) => r.status === "cancelled").length;
  return {
    from: "",
    to: "",
    completed,
    failed,
    cancelled,
    success_rate: completed + failed ? completed / (completed + failed) : null,
    total_cost: RUNS.reduce((s, r) => s + (r.cost ?? 0), 0),
    currency: "USD",
  };
}

/** GET /trends?metric&days —— 简报趋势序列（点按北京时间日界线升序） */
export async function fetchTrend(
  metric: "knowledge_growth" | "ai_cost",
  days = 7,
): Promise<TrendSeries> {
  if (!isMockApi) return apiGet(`/trends${qs({ metric, days })}`);
  await latency(120);
  const src = metric === "knowledge_growth" ? TREND_KNOWLEDGE : TREND_COST;
  return { points: src.map((p) => ({ time: String(p.time), value: p.value })) };
}

/** GET /artifacts/:type/:ref —— Agent 聚合结果集快照（§11.3） */
export async function fetchArtifact(type: string, ref: string): Promise<ArtifactResult | null> {
  if (!isMockApi) {
    const data = await apiGet<Omit<ArtifactResult, "type">>(
      `/artifacts/${encodeURIComponent(type)}/${encodeURIComponent(ref)}`,
    );
    return data ? ({ type, ...data } as ArtifactResult) : null;
  }
  await latency(120);
  return null;
}

/** POST /agent/runs/:id/cancel —— 停止生成（§11.2）：先取消上游推理，再断 SSE */
export async function cancelAgentRun(id: string): Promise<void> {
  if (!isMockApi) {
    await apiPost(`/agent/runs/${encodeURIComponent(id)}/cancel`, {});
    return;
  }
  await latency(60);
}
