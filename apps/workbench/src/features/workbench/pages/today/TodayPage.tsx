import { useEffect, useState } from "react";
import { AgentMessage } from "@/components/ai/AgentMessage";
import { InsightCards } from "@/components/data/InsightCards";
import { ThinkingState } from "@/components/ai/ThinkingState";
import { useWorkbench } from "../../context/WorkbenchContext";
import { fetchBriefing, fetchEvidence, fetchKnowledgeDelta, fetchOverviewStats, fetchTrend } from "../../data/api";
import { isMockApi } from "../../data/client";
import { EVIDENCE, TREND_COST, TREND_KNOWLEDGE } from "../../data/fixtures";
import { TASK_TYPE_LABELS, PageHead, Pill } from "../../components/bits";
import type { Briefing, BriefingMetric, EvidenceItem, KnowledgeDeltaRow, OverviewStats, TrendSeries } from "../../types";

/** 北京时间日期（YYYY-MM-DD）；无参数返回今天 */
function beijingDay(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  return new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
}

const STATUS_LABELS: Record<string, string> = {
  completed: "完成",
  failed: "失败",
  cancelled: "手动停止",
  running: "进行中",
  queued: "排队中",
};

interface ExecGroup {
  type: string;
  label: string;
  total: number;
  byStatus: Record<string, number>;
}

/** 人话版简报摘要：替代后端凑字的 summary_tokens */
function humanSummary(groups: ExecGroup[], total: number, verified: number | null, completeness: number | null): string {
  if (!total) return "今日暂无执行记录。";
  const parts = groups.map((g) => {
    const segs = (["completed", "failed", "cancelled", "running", "queued"] as const)
      .filter((st) => g.byStatus[st])
      .map((st) => `${g.byStatus[st]} ${STATUS_LABELS[st]}`)
      .join(" / ");
    return `${g.label} ${g.total} 次（${segs}）`;
  });
  const kb = [
    verified != null ? `全库已验证知识项 ${verified.toLocaleString("zh-CN")}` : null,
    completeness != null ? `平均完整度 ${Math.round(completeness * 100)}%` : null,
  ]
    .filter(Boolean)
    .join("，");
  return `今日执行 ${total} 次：${parts.join("、")}。${kb ? `${kb}。` : ""}`;
}

function KpiCard({ m }: { m: BriefingMetric }) {
  const { navigate } = useWorkbench();
  return (
    <button
      className="wb-kpi wb-card"
      data-drill={m.drillTo ? true : undefined}
      title={m.note}
      onClick={() => m.drillTo && navigate(m.drillTo.page, m.drillTo.params)}
    >
      <span className="wb-kpi-label">{m.label}</span>
      <span className="wb-kpi-value" data-na={m.value == null || undefined}>
        {m.value == null ? "N/A" : m.value.toLocaleString("zh-CN")}
        {m.unit ?? ""}
      </span>
      {m.delta && (
        <Pill tone={m.deltaGood ? "green" : "orange"}>{m.delta}</Pill>
      )}
      <span className="wb-kpi-note">{m.note}</span>
    </button>
  );
}

/** 页面一：今日简报（规格书 §3）—— 以 AI 简报为主体，不是 Dashboard */
export function TodayPage() {
  const { navigate, sendIntent, openEvidence } = useWorkbench();
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [failed, setFailed] = useState(false);
  const [trends, setTrends] = useState<Partial<Record<"knowledge_growth" | "ai_cost", TrendSeries>>>({});
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [knowledgeDelta, setKnowledgeDelta] = useState<KnowledgeDeltaRow[]>([]);
  const evidenceCache = useState<{ items: EvidenceItem[] | null }>(() => ({ items: null }))[0];

  useEffect(() => {
    let alive = true;
    fetchBriefing()
      .then((b) => alive && setBriefing(b))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  // real 模式：趋势卡数据取 GET /trends（契约 §11）；缺快照时该指标点为 null
  useEffect(() => {
    if (isMockApi) return;
    for (const m of ["knowledge_growth", "ai_cost"] as const) {
      fetchTrend(m, 7)
        .then((t) => setTrends((prev) => ({ ...prev, [m]: t })))
        .catch(() => undefined);
    }
  }, []);

  // real 模式：知识库概览统计（含服务端 avg_completeness）与按作品的当日知识增量
  useEffect(() => {
    if (isMockApi) return;
    fetchOverviewStats().then(setOverview).catch(() => undefined);
    fetchKnowledgeDelta(beijingDay())
      .then(setKnowledgeDelta)
      .catch(() => undefined);
  }, []);

  /** real 模式"查看依据"：按 action.evidence_refs 从 GET /evidence 找记录打开 */
  const openEvidenceRef = (refs?: string[]) => {
    if (!refs?.length) return;
    const open = (items: EvidenceItem[]) => {
      const hit = items.find((e) => refs.includes(e.id));
      if (hit) openEvidence(hit);
    };
    if (evidenceCache.items) open(evidenceCache.items);
    else
      fetchEvidence()
        .then((items) => {
          evidenceCache.items = items;
          open(items);
        })
        .catch(() => undefined);
  };

  if (failed) {
    return (
      <div className="wb-page">
        <PageHead title="今日简报" />
        <div className="wb-card" style={{ padding: 24, fontSize: 13 }}>
          简报生成失败：数据服务暂不可用。
          <button className="wb-btn" style={{ marginLeft: 10 }} onClick={() => location.reload()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!briefing) {
    return (
      <div className="wb-page">
        <PageHead title="今日简报" sub="AI 正在生成…" />
        <div className="wb-card wb-today-summary">
          <ThinkingState
            steps={[
              { id: "s1", label: "汇总过去 24 小时执行结果" },
              { id: "s2", label: "核对指标口径与证据" },
              { id: "s3", label: "撰写运营结论" },
            ]}
            active
          />
        </div>
      </div>
    );
  }

  /** real 模式趋势卡：仅当序列含 ≥2 个有效点时渲染（全 null = 无快照，不渲染） */
  const realTrendCards = (["knowledge_growth", "ai_cost"] as const).flatMap((m) => {
    const pts = (trends[m]?.points ?? []).filter((x) => x.value != null);
    if (pts.length < 2) return [];
    const sum = pts.reduce((acc, x) => acc + (x.value ?? 0), 0);
    return [
      m === "knowledge_growth"
        ? {
            id: "knowledge",
            title: "知识增长（7 天）",
            value: `${sum >= 0 ? "+" : ""}${Math.round(sum)}`,
            series: pts.map((x, i) => ({ time: i, value: x.value ?? 0 })),
            footnote: "可读章节库存净增量（服务端口径）",
          }
        : {
            id: "cost",
            title: "AI 成本（7 天）",
            value: `$${sum.toFixed(2)}`,
            series: pts.map((x, i) => ({ time: i, value: x.value ?? 0 })),
            formatValue: (v: number) => `$${v.toFixed(2)}`,
            footnote: "供应商回执去重 · USD",
          },
    ];
  });

  const avgCompleteness = overview?.avg_completeness ?? null;

  /** real 模式：知识库四指标（产品决策：知识库为中心，执行类指标降级到执行概览） */
  const verifiedMetric = briefing.metrics.find((m) => m.key === "verified_items");
  const realKpis: BriefingMetric[] = [
    {
      key: "verified_items",
      label: "已验证知识项",
      value: verifiedMetric?.value ?? null,
      delta: verifiedMetric?.delta && !/^[+-]?0$/.test(verifiedMetric.delta) ? verifiedMetric.delta : undefined,
      deltaGood: verifiedMetric?.deltaGood ?? true,
      note: verifiedMetric?.note ?? "已发布版本中带证据的角色、章节、场景及有据出场关系",
      drillTo: { page: "knowledge", params: {} },
    },
    {
      key: "avg_completeness",
      label: "全库平均完整度",
      value: avgCompleteness != null ? Math.round(avgCompleteness * 100) : null,
      unit: "%",
      note: "全部已发布作品知识档案完整度的均值（服务端 stats/overview.avg_completeness）",
      drillTo: { page: "knowledge", params: {} },
    },
    {
      key: "open_gaps",
      label: "待补缺口",
      value: overview?.open_gaps ?? null,
      note: "全部已发布作品中未验证/缺失的知识检查项总数",
      drillTo: { page: "knowledge", params: {} },
    },
    {
      key: "quality_issues",
      label: "质检问题",
      value: overview?.quality_issues ?? null,
      note: "质量扫描累计发现、尚未解决的问题数",
      drillTo: { page: "knowledge", params: {} },
    },
  ];

  /** real 模式：当日执行分组用服务端口径（briefing.execution，第二批 #12） */
  const execGroups: ExecGroup[] = (briefing.execution?.by_type ?? []).map((t) => ({
    type: t.task_type,
    label: TASK_TYPE_LABELS[t.task_type] ?? t.task_type,
    total: t.total,
    byStatus: t.by_status,
  }));
  const execTotal = briefing.execution?.total ?? execGroups.reduce((a, g) => a + g.total, 0);

  /** real 模式：风险按来源聚合去重，用当日失败 run 的 error_summary 补真实原因 */
  const riskGroups = (() => {
    const map = new Map<
      string,
      { title: string; level: "high" | "mid" | "low"; count: number; error?: string }
    >();
    for (const r of briefing.risks) {
      const g = map.get(r.title) ?? { title: r.title, level: r.level, count: 0 };
      g.count += 1;
      if (r.level === "high") g.level = "high";
      map.set(r.title, g);
    }
    // 失败原因后端直出（risk.detail / error_summary，第二批 #13）
    for (const r of briefing.risks) {
      const g = map.get(r.title)!;
      g.count += (r.occurrences ?? 1) - 1; // occurrences 含本次，上面已计 1
      if (!g.error && r.detail) g.error = r.detail;
    }
    return [...map.values()];
  })();

  return (
    <div className="wb-page">
      <PageHead
        title="今日简报"
        sub={isMockApi ? "2026-11-25 · 北京时间" : `${beijingDay(briefing.generated_at)} · 北京时间`}
        actions={
          <div className="wb-brief-meta">
            <span>
              生成于 <b>{briefing.generated_at.slice(11, 16)}</b>
            </span>
            <span>
              数据截至 <b>{briefing.data_until.slice(11, 16)}</b>
            </span>
          </div>
        }
      />

      {/* AI 简报主体：thinking → summary → 趋势 artifact → follow-up。
          real 模式：摘要/指标/风险均来自 GET /briefing 真实数据；
          趋势 artifact、思考细节与预设追问属于演示内容，仅在 mock 模式渲染。 */}
      <div className="wb-card wb-today-summary">
        <AgentMessage
          thinkingSteps={
            isMockApi
              ? [
                  { id: "s1", label: "汇总过去 24 小时执行结果", detail: "4 项完成 · 1 项失败" },
                  { id: "s2", label: "核对指标口径与证据", detail: "引用 ev-1 / ev-3" },
                  { id: "s3", label: "撰写运营结论" },
                ]
              : [
                  { id: "s1", label: "汇总当日执行结果" },
                  { id: "s2", label: "核对指标口径" },
                  { id: "s3", label: "撰写运营结论" },
                ]
          }
          tokens={
            isMockApi
              ? briefing.summary_tokens.map((s) => ({ t: s }))
              : [
                  {
                    t: humanSummary(execGroups, execTotal, verifiedMetric?.value ?? null, avgCompleteness),
                  },
                ]
          }
          artifacts={
            isMockApi
              ? [
                  <InsightCards
                    key="trends"
                    cards={[
                      {
                        id: "knowledge",
                        title: "知识增长（7 天）",
                        value: "+66",
                        delta: { value: "+57%", direction: "up", good: true },
                        series: TREND_KNOWLEDGE,
                        footnote: "已验证实体+关系 · 口径见 d-1039",
                      },
                      {
                        id: "cost",
                        title: "AI 成本（7 天）",
                        value: "$1.33",
                        delta: { value: "+51%", direction: "up", good: false },
                        series: TREND_COST,
                        formatValue: (v) => `$${v.toFixed(2)}`,
                        footnote: "知识抽取任务占比 72%",
                      },
                    ]}
                  />,
                ]
              : realTrendCards.length
                ? [<InsightCards key="trends-real" cards={realTrendCards} />]
                : []
          }
          followUps={
            isMockApi
              ? ["为什么 Bangumi 同步一直失败？", "展开今天的待决事项", "对比上周同期的知识增长"]
              : []
          }
          onFollowUp={sendIntent}
          active
        />
      </div>

      {/* 核心指标（规格书 §3.4：N/A 不展示虚假的 0，数字支持下钻） */}
      <section className="wb-section">
        <div className="wb-section-title">核心指标</div>
        <div className="wb-kpi-grid">
          {(isMockApi ? briefing.metrics : realKpis).map((m) => (
            <KpiCard key={m.key} m={m} />
          ))}
        </div>
      </section>

      {/* 今日知识增量（real，第二批 #10）：哪部作品今天补了多少知识；无增量时隐藏 */}
      {!isMockApi && knowledgeDelta.length > 0 && (
        <section className="wb-section">
          <div className="wb-section-title">今日知识增量</div>
          <div className="wb-card">
            {knowledgeDelta.map((r) => (
              <button
                key={r.work_id}
                className="wb-exec-row"
                onClick={() => navigate("knowledge", { work_id: r.work_id })}
              >
                <span className="wb-exec-label">{r.title}</span>
                <span className="wb-exec-segs">
                  {r.by_kind?.character ? <Pill tone="green">角色 +{r.by_kind.character}</Pill> : null}
                  {r.by_kind?.chapter ? <Pill tone="green">章节 +{r.by_kind.chapter}</Pill> : null}
                  {r.by_kind?.scene ? <Pill tone="green">场景 +{r.by_kind.scene}</Pill> : null}
                  {r.by_kind?.relation ? <Pill tone="green">关系 +{r.by_kind.relation}</Pill> : null}
                  {!r.by_kind && r.new_verified_items != null && (
                    <Pill tone="green">已验证 +{r.new_verified_items}</Pill>
                  )}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 今日执行概览（real）：按任务类型分组，回答「执行了什么/完成了什么/哪些失败/其余去哪了」 */}
      {!isMockApi && execGroups.length > 0 && (
        <section className="wb-section">
          <div className="wb-section-title">今日执行概览</div>
          <div className="wb-card">
            {execGroups.map((g) => (
              <button key={g.type} className="wb-exec-row" onClick={() => navigate("activity")}>
                <span className="wb-exec-label">{g.label}</span>
                <span className="wb-exec-total wb-mono">{g.total} 次</span>
                <span className="wb-exec-segs">
                  {(["completed", "failed", "cancelled", "running", "queued"] as const)
                    .filter((st) => g.byStatus[st])
                    .map((st) => (
                      <Pill
                        key={st}
                        tone={st === "completed" ? "green" : st === "failed" ? "red" : st === "cancelled" ? "neutral" : "blue"}
                      >
                        {STATUS_LABELS[st]} {g.byStatus[st]}
                      </Pill>
                    ))}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 风险摘要：无风险时不渲染该区块 */}
      {briefing.risks.length > 0 && (
        <section className="wb-section">
          <div className="wb-section-title">风险与异常</div>
          <div className="wb-card">
            {(isMockApi ? [] : riskGroups).map((g) => (
              <div key={g.title} className="wb-risk-row">
                <Pill tone={g.level === "high" ? "red" : g.level === "mid" ? "orange" : "info"}>
                  {g.level === "high" ? "高" : g.level === "mid" ? "中" : "低"}
                </Pill>
                <div>
                  <div style={{ fontWeight: 550 }}>
                    {g.title}
                    {g.count > 1 ? ` ×${g.count}` : ""}
                  </div>
                  <div className="wb-risk-detail">{g.error ?? "执行失败，请前往执行记录核对详情。"}</div>
                </div>
                <button
                  className="wb-btn"
                  style={{ marginLeft: "auto", flexShrink: 0 }}
                  onClick={() => navigate("activity")}
                >
                  执行记录
                </button>
              </div>
            ))}
            {(isMockApi ? briefing.risks : []).map((r) => (
              <div key={r.id} className="wb-risk-row">
                <Pill tone={r.level === "high" ? "red" : r.level === "mid" ? "orange" : "info"}>
                  {r.level === "high" ? "高" : r.level === "mid" ? "中" : "低"}
                </Pill>
                <div>
                  <div style={{ fontWeight: 550 }}>{r.title}</div>
                  <div className="wb-risk-detail">{r.detail}</div>
                </div>
                {r.decision_id && (
                  <button
                    className="wb-btn"
                    style={{ marginLeft: "auto", flexShrink: 0 }}
                    onClick={() => navigate("inbox", { decision_id: r.decision_id! })}
                  >
                    去处理
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* AI 推荐行动（规格书 §3.5：查看/依据/解释/计划/转收件箱）。
          后端 actions 为空时整区隐藏；"查看依据"依赖证据面板 fixtures，仅 mock 模式展示。 */}
      {briefing.actions.length > 0 && (
        <section className="wb-section">
          <div className="wb-section-title">AI 推荐行动</div>
          <div className="wb-card">
            {briefing.actions.map((a) => (
              <div key={a.id} className="wb-action-row">
                <div className="wb-action-main">
                  <div className="wb-action-title">{a.title}</div>
                  <div className="wb-action-rationale">{a.rationale}</div>
                </div>
                <div className="wb-action-ops">
                  {isMockApi ? (
                    <button className="wb-btn" onClick={() => openEvidence(EVIDENCE[1])}>
                      查看依据
                    </button>
                  ) : (
                    a.evidence_refs?.length ? (
                      <button className="wb-btn" onClick={() => openEvidenceRef(a.evidence_refs)}>
                        查看依据
                      </button>
                    ) : null
                  )}
                  {a.decision_id ? (
                    <button
                      className="wb-btn"
                      onClick={() => navigate("inbox", { decision_id: a.decision_id! })}
                    >
                      转收件箱
                    </button>
                  ) : (
                    <button
                      className="wb-btn"
                      data-variant="primary"
                      onClick={() => sendIntent(a.intent)}
                    >
                      让 AI 执行
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
