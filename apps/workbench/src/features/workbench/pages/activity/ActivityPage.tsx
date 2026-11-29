import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Tabs, TabsList, TabsTab } from "@/ui";
import { ToolCall } from "@/components/ai/ToolCall";
import { Timeline } from "@/components/data/Timeline";
import { useWorkbench } from "../../context/WorkbenchContext";
import { fetchRun, fetchRunEvents, fetchRuns, fetchRunsStats, workTitle } from "../../data/api";
import { isMockApi } from "../../data/client";
import { PageHead, Pill, RUN_STATUS, TASK_TYPE_LABELS, fmtDuration, fmtMoney, fmtTime, fmtTokens } from "../../components/bits";
import type { AgentRunEvent, AgentRunSummary, RunsStats } from "../../types";

function RunDetail({ run }: { run: AgentRunSummary }) {
  const { navigate, sendIntent } = useWorkbench();
  const [events, setEvents] = useState<AgentRunEvent[] | null>(null);
  const [replaying, setReplaying] = useState(false);

  useEffect(() => {
    setEvents(null);
    setReplaying(false);
    fetchRunEvents(run.run_id).then(setEvents).catch(() => setEvents([]));
  }, [run.run_id]);

  const toolEvents = (events ?? []).filter((e) => e.type === "tool_call" || e.type === "error" || e.type === "decision");

  return (
    <div className="wb-card wb-detail">
      <div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Pill tone={RUN_STATUS[run.status].tone}>{RUN_STATUS[run.status].label}</Pill>
          <span className="wb-mono" style={{ fontSize: 11, color: "var(--folio-ink-3)" }}>
            {run.run_id} · {run.task_type}
          </span>
        </div>
        <div className="wb-detail-title" style={{ marginTop: 8 }}>{run.task_name}</div>
        <div className="wb-detail-desc">
          {run.result_summary ?? run.error_summary ?? "（无结果摘要）"}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          {run.related_work_id && (
            <button className="wb-btn" onClick={() => navigate("knowledge", { work_id: run.related_work_id! })}>
              关联作品：{workTitle(run.related_work_id)}
            </button>
          )}
          {run.related_decision_id && (
            <button className="wb-btn" onClick={() => navigate("inbox", { decision_id: run.related_decision_id! })}>
              关联决策 {run.related_decision_id}
            </button>
          )}
          <button className="wb-btn" onClick={() => sendIntent(`分析执行记录 ${run.run_id}：${run.task_name} 的${run.status === "failed" ? "失败原因" : "执行过程"}`)}>
            让 AI 追问
          </button>
        </div>
      </div>

      {/* Usage（规格书 §6.5：耗时/Token/成本） */}
      <div className="wb-usage-grid">
        <div className="wb-usage wb-card"><b>耗时</b><span>{fmtDuration(run.duration_ms)}</span></div>
        <div className="wb-usage wb-card"><b>输入</b><span>{fmtTokens(run.input_tokens)}</span></div>
        <div className="wb-usage wb-card"><b>输出</b><span>{fmtTokens(run.output_tokens)}</span></div>
        <div className="wb-usage wb-card"><b>成本</b><span>{fmtMoney(run.cost, run.currency)}</span></div>
        <div className="wb-usage wb-card"><b>工具</b><span>{run.tool_count ?? "—"}</span></div>
      </div>

      {/* Thinking + Tool trace：先业务结果，再展开过程（规格书 §6.1） */}
      <section className="wb-section">
        <div className="wb-section-title">{replaying ? "回放执行过程（只读）" : "执行过程"}</div>
        {events == null ? (
          <div style={{ fontSize: 12, color: "var(--folio-ink-3)" }}>加载事件流…</div>
        ) : toolEvents.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--folio-ink-3)" }}>该任务没有记录详细事件（历史任务仅有摘要）。</div>
        ) : (
          <ToolCall
            active={replaying}
            revealCount={replaying ? undefined : toolEvents.length}
            items={toolEvents.map((e) => ({
              id: e.event_id,
              tool: e.tool_name?.split(".")[0] ?? "terminal",
              label: e.summary ?? e.tool_name ?? e.type,
              status:
                e.status === "failed" || e.type === "error"
                  ? ("error" as const)
                  : e.status === "retrying"
                    ? ("running" as const)
                    : ("done" as const),
              durationMs: e.duration_ms,
              detail: e.tool_name ? `${e.tool_name} · ${fmtTime(e.timestamp)}` : fmtTime(e.timestamp),
            }))}
          />
        )}
      </section>

      {/* Timeline（按 sequence 排序，规格书 §6.7） */}
      {events && events.length > 0 && (
        <Timeline
          title="事件时间线"
          events={events.map((e) => ({
            id: e.event_id,
            time: fmtTime(e.timestamp),
            title: e.summary ?? e.type,
            status: e.type === "error" || e.status === "failed" ? "pending" : "done",
          }))}
        />
      )}

      {/* Replay（规格书 §6.6：回放只读，不重新执行写操作） */}
      <div className="wb-detail-actions">
        <button className="wb-btn" disabled={replaying || !events?.length} onClick={() => setReplaying(true)}>
          <RotateCcw aria-hidden /> {replaying ? "回放中（只读）" : "回放执行过程"}
        </button>
        <button className="wb-btn" onClick={() => sendIntent(`重新发起任务：${run.task_name}（先做风险评估）`)}>
          重新执行（需新风险评估）
        </button>
      </div>
    </div>
  );
}

/** 页面四：执行记录（规格书 §6） */
export function ActivityPage() {
  const { route } = useWorkbench();
  const [filter, setFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [shown, setShown] = useState(50);
  const [list, setList] = useState<AgentRunSummary[] | null>(null);
  const [active, setActive] = useState<AgentRunSummary | null>(null);

  // 筛选变化时重置显示窗口（长列表分批渲染）
  useEffect(() => {
    setShown(50);
  }, [filter, typeFilter]);

  const reload = useCallback(() => {
    fetchRuns({ status: filter }).then(setList).catch(() => setList([]));
  }, [filter]);
  useEffect(reload, [reload]);

  useEffect(() => {
    const id = route.params.run_id;
    if (id) fetchRun(id).then((r) => r && setActive(r)).catch(() => undefined);
  }, [route.params.run_id]);

  useEffect(() => {
    if (!active && list?.length) setActive(list[0]);
  }, [list, active]);

  const done = list?.filter((r) => r.status === "completed").length ?? 0;
  const failed = list?.filter((r) => r.status === "failed").length ?? 0;

  // real 模式：统计条取 GET /runs/stats（最近 7 天，服务端口径；契约 §11）
  const [stats, setStats] = useState<RunsStats | null>(null);
  useEffect(() => {
    if (isMockApi) return;
    fetchRunsStats()
      .then(setStats)
      .catch(() => undefined);
  }, []);

  return (
    <div className="wb-page">
      <PageHead
        title="执行记录"
        sub="可审计的 Agent Execution History"
        actions={
          <Tabs value={filter} onValueChange={(v) => v && setFilter(v)}>
            <TabsList className="wb-panel-tabs" style={{ padding: 0 }} aria-label="状态筛选">
              <TabsTab className="wb-panel-tab" value="all">全部</TabsTab>
              <TabsTab className="wb-panel-tab" value="completed">已完成</TabsTab>
              <TabsTab className="wb-panel-tab" value="failed">失败</TabsTab>
              <TabsTab className="wb-panel-tab" value="cancelled">已取消</TabsTab>
            </TabsList>
          </Tabs>
        }
      />

      <div className="wb-card wb-inbox-summary">
        {isMockApi || !stats ? (
          <>
            <span><b>{done}</b>自动完成</span>
            <span><b>{failed}</b>失败</span>
            <span><b>{list && list.length ? Math.round((done / list.length) * 100) : 0}%</b>成功率</span>
          </>
        ) : (
          <>
            <span title="最近 7 天，服务端口径"><b>{stats.completed ?? "N/A"}</b>自动完成</span>
            <span title="最近 7 天，服务端口径"><b>{stats.failed ?? "N/A"}</b>失败</span>
            <span title="最近 7 天，服务端口径"><b>{stats.cancelled ?? "N/A"}</b>已取消</span>
            <span title="completed / (completed + failed)">
              <b>{stats.success_rate != null ? `${Math.round(stats.success_rate * 100)}%` : "N/A"}</b>成功率
            </span>
          </>
        )}
      </div>

      <div className="wb-act-layout">
        <div className="wb-card" role="list" aria-label="执行记录列表">
          {list != null && list.length > 0 && (
            <div className="wb-type-chips" aria-label="任务类型筛选">
              <button className="wb-type-chip" data-active={typeFilter === "all" || undefined} onClick={() => setTypeFilter("all")}>
                全部类型
              </button>
              {[...new Set(list.map((r) => r.task_type))].map((t) => (
                <button
                  key={t}
                  className="wb-type-chip"
                  data-active={typeFilter === t || undefined}
                  onClick={() => setTypeFilter(t)}
                >
                  {TASK_TYPE_LABELS[t] ?? t}
                </button>
              ))}
            </div>
          )}
          {list == null ? (
            <div style={{ padding: 20, fontSize: 12.5, color: "var(--folio-ink-3)" }}>加载中…</div>
          ) : list.length === 0 ? (
            <div style={{ padding: 20, fontSize: 12.5, color: "var(--folio-ink-3)" }}>当前筛选下没有执行记录。</div>
          ) : typeFilter !== "all" && !list.some((r) => r.task_type === typeFilter) ? (
            <div style={{ padding: 20, fontSize: 12.5, color: "var(--folio-ink-3)" }}>
              该类型下没有记录。 <a className="wb-link" onClick={() => setTypeFilter("all")}>查看全部类型</a>
            </div>
          ) : (
            list
              .filter((r) => typeFilter === "all" || r.task_type === typeFilter)
              .slice(0, shown)
              .map((r) => (
              <button
                key={r.run_id}
                role="listitem"
                className="wb-run-item"
                data-active={active?.run_id === r.run_id || undefined}
                onClick={() => setActive(r)}
              >
                <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <Pill tone={RUN_STATUS[r.status].tone}>{RUN_STATUS[r.status].label}</Pill>
                  <span className="wb-mono" style={{ fontSize: 11, color: "var(--folio-ink-3)" }}>{r.run_id}</span>
                </span>
                <span className="wb-decision-title">{r.task_name}</span>
                <span className="wb-decision-meta">
                  {fmtTime(r.started_at, true)} · {fmtDuration(r.duration_ms)} · {fmtMoney(r.cost, r.currency)}
                </span>
              </button>
              ))
          )}
          {list != null &&
            list.filter((r) => typeFilter === "all" || r.task_type === typeFilter).length > shown && (
              <button className="wb-btn wb-show-more" onClick={() => setShown((n) => n + 100)}>
                显示更多（还有 {list.filter((r) => typeFilter === "all" || r.task_type === typeFilter).length - shown} 条）
              </button>
            )}
        </div>

        {active ? (
          <RunDetail key={active.run_id} run={active} />
        ) : (
          <div className="wb-card" style={{ padding: 32, textAlign: "center", fontSize: 12.5, color: "var(--folio-ink-3)" }}>
            从左侧选择一次执行查看详情
          </div>
        )}
      </div>
    </div>
  );
}
