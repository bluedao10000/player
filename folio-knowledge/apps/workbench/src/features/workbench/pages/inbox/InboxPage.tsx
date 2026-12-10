import { useCallback, useEffect, useState } from "react";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/ui";
import { Tabs, TabsList, TabsTab } from "@/ui";
import { useWorkbench } from "../../context/WorkbenchContext";
import { fetchDecision, fetchDecisions, resolveDecision } from "../../data/api";
import { DECISION_STATUS, PageHead, Pill, RISK_LABEL, RISK_TONE, fmtTime } from "../../components/bits";
import type { DecisionItem, RiskLevel } from "../../types";

type Filter = "all" | "pending" | RiskLevel;

function DiffList({ item }: { item: DecisionItem }) {
  if (!item.diff?.length) {
    return <div style={{ fontSize: 12, color: "var(--folio-ink-3)" }}>无字段级差异</div>;
  }
  return (
    <div className="wb-card">
      {item.diff.map((d, i) => (
        <div key={i} className="wb-diff-row">
          <span className="wb-diff-kind" data-kind={d.kind}>
            {d.kind === "add" ? "新增" : d.kind === "del" ? "删除" : "修改"}
          </span>
          <span className="wb-diff-field">{d.field}</span>
          <span className="wb-diff-change">
            {d.before && <del>{d.before}</del>}
            {d.after && <ins>{d.after}</ins>}
          </span>
        </div>
      ))}
    </div>
  );
}

function DecisionDetail({
  item,
  onResolved,
}: {
  item: DecisionItem;
  onResolved: () => void;
}) {
  const { navigate, sendIntent, openEvidence } = useWorkbench();
  const [tab, setTab] = useState("assessment");
  const [confirming, setConfirming] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = item.status === "pending";

  const doResolve = useCallback(
    async (action: "approve" | "reject" | "snooze") => {
      setSubmitting(true);
      const res = await resolveDecision(item.id, action, note || undefined, item.expected_revision);
      setSubmitting(false);
      setConfirming(false);
      if (res.conflict) {
        // 409 Revision Conflict：刷新最新提案，要求重新比较（规格书 §4.7）
        setConflict(true);
        return;
      }
      onResolved();
    },
    [item, note, onResolved],
  );

  return (
    <div className="wb-card wb-detail">
      <div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Pill tone={RISK_TONE[item.risk_level]}>{RISK_LABEL[item.risk_level]}</Pill>
          <Pill tone={DECISION_STATUS[item.status].tone}>{DECISION_STATUS[item.status].label}</Pill>
          <span className="wb-mono" style={{ fontSize: 11, color: "var(--folio-ink-3)" }}>
            {item.id} · rev {item.expected_revision ?? "—"}
          </span>
        </div>
        <div className="wb-detail-title" style={{ marginTop: 8 }}>{item.title}</div>
        {item.description && <div className="wb-detail-desc">{item.description}</div>}
      </div>

      <div className="wb-kv-grid">
        <div className="wb-kv"><b>置信度</b><span>{item.confidence != null ? `${(item.confidence * 100).toFixed(0)}%` : "—"}</span></div>
        <div className="wb-kv"><b>影响作品</b><span>{item.affected_works}</span></div>
        <div className="wb-kv"><b>影响记录</b><span>{item.affected_records ?? "—"}</span></div>
        <div className="wb-kv"><b>证据</b><span>{item.evidence_count}</span></div>
        <div className="wb-kv"><b>回滚</b><span>{item.rollback_available ? "可用" : "不可用"}</span></div>
        <div className="wb-kv"><b>过期时间</b><span style={{ fontSize: 12 }}>{item.expires_at ? fmtTime(item.expires_at, true) : "—"}</span></div>
      </div>

      <Tabs value={tab} onValueChange={(v) => v && setTab(v)}>
        <TabsList className="wb-panel-tabs" aria-label="决策详情" style={{ padding: 0 }}>
          <TabsTab className="wb-panel-tab" value="assessment">Assessment</TabsTab>
          <TabsTab className="wb-panel-tab" value="evidence">Evidence</TabsTab>
          <TabsTab className="wb-panel-tab" value="impact">Impact</TabsTab>
        </TabsList>
      </Tabs>

      {tab === "assessment" && (
        <div style={{ fontSize: 12.5, lineHeight: 1.7, color: "var(--folio-ink-2)" }}>
          {item.assessment ?? "AI 尚未生成评估。"}
        </div>
      )}
      {tab === "evidence" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <button
            className="wb-ev-item"
            onClick={() =>
              openEvidence({
                id: "ev-x",
                kind: "source",
                title: `${item.title} —— 证据包（${item.evidence_count} 项）`,
                detail: "证据清单与来源锚点由后端提供；此处展示聚合入口。",
                ref: item.id,
              })
            }
          >
            <span className="wb-ev-kind">evidence</span>
            查看全部 {item.evidence_count} 项证据
          </button>
        </div>
      )}
      {tab === "impact" && (
        <>
          <DiffList item={item} />
          {item.rollback_summary && (
            <div style={{ fontSize: 12, color: "var(--folio-ink-3)" }}>
              回滚方案：{item.rollback_summary}
            </div>
          )}
        </>
      )}

      {conflict && (
        <div style={{ padding: "9px 12px", fontSize: 12, background: "var(--folio-red-tint)", color: "var(--folio-red-ink)", borderRadius: "var(--folio-radius-control)" }}>
          版本冲突（409）：提案已被更新。最新差异已刷新，请重新比较后再提交，系统不会自动覆盖。
        </div>
      )}
      {item.resolution_note && !pending && (
        <div style={{ fontSize: 12, color: "var(--folio-ink-3)" }}>
          处理记录：{item.resolution_note}
          {item.run_id && (
            <>
              {" · "}
              <a className="wb-link" onClick={() => navigate("activity", { run_id: item.run_id! })}>
                执行回执 {item.run_id}
              </a>
            </>
          )}
        </div>
      )}

      {pending && (
        <div className="wb-detail-actions">
          <button className="wb-btn" data-variant="primary" disabled={submitting} onClick={() => setConfirming(true)}>
            批准
          </button>
          <button className="wb-btn" disabled={submitting} onClick={() => sendIntent(`修改提案 ${item.id}：`)}>
            修改提案
          </button>
          <button className="wb-btn" data-variant="danger" disabled={submitting} onClick={() => setRejecting((v) => !v)}>
            驳回
          </button>
          <button className="wb-btn" disabled={submitting} onClick={() => doResolve("snooze")}>
            稍后处理
          </button>
        </div>
      )}
      {rejecting && pending && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <textarea
            className="wb-reject-note"
            placeholder="驳回理由（必填，将返回给 AI 重新起草）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div>
            <button className="wb-btn" data-variant="danger" disabled={!note.trim() || submitting} onClick={() => doResolve("reject")}>
              确认驳回
            </button>
          </div>
        </div>
      )}

      {/* 批准最终确认（规格书 §4.5：展示范围与风险后再提交） */}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogBackdrop className="wb-backdrop" data-dialog />
        <DialogContent className="wb-dialog">
          <DialogTitle style={{ fontSize: 14.5, fontWeight: 650 }}>确认批准</DialogTitle>
          <DialogDescription style={{ marginTop: 8, fontSize: 12.5, lineHeight: 1.7, color: "var(--folio-ink-2)" }}>
            {item.title}。此操作为 {RISK_LABEL[item.risk_level]}，影响 {item.affected_works} 部作品、
            {item.affected_records ?? 0} 条记录。将提交 Decision ID 与 Expected Revision（rev {item.expected_revision}），
            由后端执行并返回回执。
          </DialogDescription>
          <div style={{ display: "flex", gap: 8, marginTop: 16, justifyContent: "flex-end" }}>
            <button className="wb-btn" onClick={() => setConfirming(false)}>取消</button>
            <button className="wb-btn" data-variant="primary" disabled={submitting} onClick={() => doResolve("approve")}>
              {submitting ? "提交中…" : "确认批准"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** 页面二：决策收件箱（规格书 §4） */
export function InboxPage() {
  const { route, dataVersion, navigate } = useWorkbench();
  const [filter, setFilter] = useState<Filter>("all");
  const [list, setList] = useState<DecisionItem[] | null>(null);
  const [active, setActive] = useState<DecisionItem | null>(null);

  const reload = useCallback(() => {
    const f = filter === "all" ? {} : filter.startsWith("L") ? { risk: filter as RiskLevel } : { status: filter };
    fetchDecisions(f).then(setList).catch(() => setList([]));
  }, [filter]);

  useEffect(reload, [reload, dataVersion]);

  // 路由参数 ?decision_id= 直达详情
  useEffect(() => {
    const id = route.params.decision_id;
    if (id) fetchDecision(id).then((d) => d && setActive(d)).catch(() => undefined);
  }, [route.params.decision_id, dataVersion]);

  useEffect(() => {
    if (!active && list?.length) setActive(list[0]);
  }, [list, active]);

  const pendingCount = list?.filter((d) => d.status === "pending").length ?? 0;
  const highCount = list?.filter((d) => d.status === "pending" && d.risk_level === "L3").length ?? 0;

  return (
    <div className="wb-page">
      <PageHead
        title="决策收件箱"
        sub="命中审批策略的操作在此等待人工判断"
        actions={
          <Tabs value={filter} onValueChange={(v) => v && setFilter(v as Filter)}>
            <TabsList className="wb-panel-tabs" style={{ padding: 0 }} aria-label="筛选">
              <TabsTab className="wb-panel-tab" value="all">全部</TabsTab>
              <TabsTab className="wb-panel-tab" value="pending">待处理{list != null && pendingCount > 0 ? `（${pendingCount}）` : ""}</TabsTab>
              <TabsTab className="wb-panel-tab" value="L3">L3</TabsTab>
              <TabsTab className="wb-panel-tab" value="L2">L2</TabsTab>
            </TabsList>
          </Tabs>
        }
      />

      <div className="wb-card wb-inbox-summary">
        <span><b>{pendingCount}</b>待处理</span>
        <span><b>{highCount}</b>高风险</span>
        <span><b>{list?.filter((d) => d.status === "expired").length ?? 0}</b>已过期</span>
      </div>

      <div className="wb-inbox-layout">
        <div className="wb-card" role="list" aria-label="决策队列">
          {list == null ? (
            <div style={{ padding: 20, fontSize: 12.5, color: "var(--folio-ink-3)" }}>加载中…</div>
          ) : list.length === 0 ? (
            filter === "all" ? (
              <div className="wb-empty">
                <div className="wb-empty-title">收件箱是空的</div>
                <div className="wb-empty-desc">
                  决策在来源同步发现数据变动、或 AI 操作命中审批策略时自动创建，经你批准后才会执行。
                  异常不等于待办——不命中策略的变更不会出现在这里。
                </div>
                <div className="wb-empty-actions">
                  <button className="wb-btn" onClick={() => navigate("today")}>查看今日简报</button>
                  <button className="wb-btn" onClick={() => navigate("activity")}>看执行记录</button>
                </div>
              </div>
            ) : (
              <div style={{ padding: 20, fontSize: 12.5, color: "var(--folio-ink-3)" }}>
                当前筛选下没有决策事项。{" "}
                <a className="wb-link" onClick={() => setFilter("all")}>查看全部</a>
              </div>
            )
          ) : (
            list.map((d) => (
              <button
                key={d.id}
                role="listitem"
                className="wb-decision-item"
                data-active={active?.id === d.id || undefined}
                onClick={() => setActive(d)}
              >
                <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <Pill tone={RISK_TONE[d.risk_level]}>{d.risk_level}</Pill>
                  <Pill tone={DECISION_STATUS[d.status].tone}>{DECISION_STATUS[d.status].label}</Pill>
                </span>
                <span className="wb-decision-title">{d.title}</span>
                <span className="wb-decision-meta">
                  {d.id} · {fmtTime(d.created_at, true)} · 影响 {d.affected_works} 部作品
                </span>
              </button>
            ))
          )}
        </div>

        {active ? (
          <DecisionDetail key={active.id + String(dataVersion)} item={active} onResolved={reload} />
        ) : list?.length ? (
          <div className="wb-card" style={{ padding: 32, textAlign: "center", fontSize: 12.5, color: "var(--folio-ink-3)" }}>
            从左侧队列选择一项决策查看详情
          </div>
        ) : null}
      </div>
    </div>
  );
}
