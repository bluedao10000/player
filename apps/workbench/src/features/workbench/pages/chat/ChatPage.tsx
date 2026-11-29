import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CheckCheck, ChevronDown, Play, Plus, RotateCcw, Square } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/ui";
import { AgentMessage } from "@/components/ai/AgentMessage";
import { ToolCall } from "@/components/ai/ToolCall";
import { useWorkbench } from "../../context/WorkbenchContext";
import { SLASH_COMMANDS, scriptById } from "../../agent/scripts";
import type { AgentScript } from "../../agent/scripts";
import { isMockApi } from "../../data/client";
import { fetchArtifact, fetchDecision, fetchPlan } from "../../data/api";
import { PLAN, WORKS } from "../../data/fixtures";
import { PageHead, Pill, fmtMoney, fmtTime } from "../../components/bits";
import type { ArtifactResult, ChatArtifact, ChatMessage, Conversation, DecisionItem, KnowledgePlan } from "../../types";

/* —— Artifact 渲染注册（ChatArtifact type → ReactNode）
   mock：按 ref 映射 fixtures；real：plan/approval 按 ref 调用契约接口取数，
   聚合型 artifact 走 GET /artifacts/:type/:ref（契约 §11.3），失败降级占位。 —— */

function ArtifactPlaceholder({ type, refId }: { type: string; refId: string }) {
  return (
    <div className="wb-card" style={{ padding: "12px 14px", fontSize: 12, color: "var(--folio-ink-3)" }}>
      结构化结果 <b>{type}</b>（ref: {refId}）—— 该结果集端点待后端补充，内容已降级为占位。
    </div>
  );
}

/** real 模式：GET /artifacts/:type/:ref 拉取 Agent 聚合结果集快照并渲染（契约 §11.3） */
function RealArtifact({ type, refId }: { type: string; refId: string }) {
  const [data, setData] = useState<ArtifactResult | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchArtifact(type, refId)
      .then((d) => alive && (d ? setData(d) : setFailed(true)))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [type, refId]);

  if (failed) return <ArtifactPlaceholder type={type} refId={refId} />;
  if (!data)
    return (
      <div className="wb-card" style={{ padding: "12px 14px", fontSize: 12, color: "var(--folio-ink-3)" }}>
        加载结构化结果…
      </div>
    );

  switch (data.type) {
    case "works-table":
      return (
        <div className="wb-card wb-artifact-works">
          <div className="wb-artifact-head">命中作品 <b>{data.total}</b> 部</div>
          <table>
            <thead>
              <tr><th>作品</th><th>类型</th><th>完整度</th><th>缺口</th><th>状态</th></tr>
            </thead>
            <tbody>
              {data.rows.map((w) => (
                <tr key={w.work_id}>
                  <td>{w.title}</td>
                  <td>{w.work_type ?? "—"}</td>
                  <td className="wb-mono">{w.completeness != null ? `${Math.round(w.completeness * 100)}%` : "N/A"}</td>
                  <td className="wb-mono">{w.gap_count ?? "—"}</td>
                  <td>
                    <Pill tone={w.publication_status === "published" ? "green" : w.publication_status === "draft" ? "blue" : "neutral"}>
                      {w.publication_status === "published" ? "已发布" : w.publication_status === "draft" ? "草稿" : "归档"}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "coverage-matrix":
      return (
        <div className="wb-card wb-artifact-works">
          <div className="wb-artifact-head">覆盖矩阵 · <b>{data.total}</b> 部作品</div>
          <table>
            <thead>
              <tr><th>作品</th><th>维度</th><th>完成/适用</th><th>完整度</th></tr>
            </thead>
            <tbody>
              {data.rows.flatMap((w) =>
                w.dimensions.map((d) => (
                  <tr key={`${w.work_id}:${d.key}`}>
                    <td>{w.title}</td>
                    <td>{d.key}</td>
                    <td className="wb-mono">
                      {d.completed_required_items ?? "—"}/{d.applicable_required_items ?? "—"}
                    </td>
                    <td className="wb-mono">{d.completeness != null ? `${Math.round(d.completeness * 100)}%` : "N/A"}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      );
    case "metric-comparison":
      return (
        <div className="wb-card" style={{ padding: "12px 14px" }}>
          <div className="wb-artifact-head">指标对比 · 截至 {fmtTime(data.as_of, true)}</div>
          <div className="wb-kpi-grid">
            {data.metrics.map((m) => (
              <div key={m.key} className="wb-kpi">
                <span className="wb-kpi-label">{m.label}</span>
                <span className="wb-kpi-value" data-na={m.value == null || undefined}>
                  {m.value == null ? "N/A" : m.value.toLocaleString("zh-CN")}
                  {m.unit ?? ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      );
    case "cost-breakdown":
      return (
        <div className="wb-card wb-artifact-works">
          <div className="wb-artifact-head">成本明细 · {data.run.task_name ?? data.run.run_id}</div>
          <table>
            <thead>
              <tr><th>时间</th><th>模型</th><th>输入</th><th>输出</th><th>成本</th></tr>
            </thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={it.call_id}>
                  <td className="wb-mono">{fmtTime(it.started_at, true)}</td>
                  <td>{it.model}</td>
                  <td className="wb-mono">{it.input_tokens ?? "—"}</td>
                  <td className="wb-mono">{it.output_tokens ?? "—"}</td>
                  <td className="wb-mono">{it.cost_usd != null ? `$${it.cost_usd.toFixed(4)}` : "N/A"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

function WorksTableArtifact() {
  const top = [...WORKS]
    .filter((w) => (w.coverage ?? 1) < 0.6)
    .sort((a, b) => (b.gap_count ?? 0) - (a.gap_count ?? 0))
    .slice(0, 6);
  return (
    <div className="wb-card" style={{ padding: "4px 14px" }}>
      {top.map((w, i) => (
        <div key={w.work_id} className="wb-plan-task">
          <span className="wb-mono" style={{ fontSize: 11, color: "var(--folio-ink-3)", width: 18 }}>
            {String(i + 1).padStart(2, "0")}
          </span>
          <main>
            {w.title}
            <small>{w.gap_count} 项缺口 · {w.quality_issue_count} 个质量问题</small>
          </main>
          <Pill tone={(w.coverage ?? 0) >= 0.45 ? "orange" : "red"}>
            {Math.round((w.coverage ?? 0) * 100)}%
          </Pill>
        </div>
      ))}
      <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--folio-ink-3)" }}>
        完整 20 部排名见作品知识页 · 按缺口密度排序
      </div>
    </div>
  );
}

function PlanArtifact({ artifactRef }: { artifactRef: string }) {
  const { sendIntent } = useWorkbench();
  const [plan, setPlan] = useState<KnowledgePlan | null>(isMockApi ? PLAN : null);

  useEffect(() => {
    if (isMockApi) return;
    let alive = true;
    fetchPlan(artifactRef)
      .then((p) => alive && setPlan(p))
      .catch(() => alive && setPlan(null));
    return () => {
      alive = false;
    };
  }, [artifactRef]);

  if (!plan) return <ArtifactPlaceholder type="plan" refId={artifactRef} />;
  return (
    <div className="wb-card wb-plan">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <b style={{ fontSize: 13.5 }}>{plan.title}</b>
        <Pill tone="blue">{plan.status === "draft" ? "草稿" : plan.status}</Pill>
        <span className="wb-mono" style={{ marginLeft: "auto", fontSize: 12, color: "var(--folio-ink-2)" }}>
          {fmtMoney(plan.estimated_cost, plan.currency)}
        </span>
      </div>
      <div className="wb-plan-objective">{plan.objective}</div>
      <div>
        {plan.tasks.map((task) => (
          <div key={task.task_id} className="wb-plan-task">
            <Pill tone={task.priority === "high" ? "red" : task.priority === "mid" ? "orange" : "neutral"}>
              {task.priority === "high" ? "高" : task.priority === "mid" ? "中" : "低"}
            </Pill>
            <main>
              {task.title}
              {task.dependencies?.length ? <small>依赖：{task.dependencies.join("、")}</small> : null}
            </main>
            <span className="wb-mono" style={{ fontSize: 11.5, color: "var(--folio-ink-3)" }}>
              {fmtMoney(task.estimated_cost, plan.currency)}
            </span>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11.5, color: "var(--folio-ink-3)", lineHeight: 1.7 }}>
        里程碑：{plan.milestones.map((m) => `${m.title}（${fmtTime(m.due_at, true)}）`).join(" · ")}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="wb-btn" data-variant="primary" onClick={() => sendIntent("批准这个计划")}>
          批准计划（rev {plan.expected_revision}）
        </button>
        <button className="wb-btn" onClick={() => sendIntent("把预算压到 5 美元以内，重新生成计划")}>
          调整预算
        </button>
      </div>
    </div>
  );
}

function MetricComparisonArtifact() {
  const items = [
    { label: "验证实体（24h）", value: "+66", note: "环比 +57%" },
    { label: "新增关系（24h）", value: "+130", note: "环比 +41%" },
    { label: "AI 成本（24h）", value: "$1.33", note: "环比 +51%" },
  ];
  return (
    <div className="wb-kpi-grid" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
      {items.map((m) => (
        <div key={m.label} className="wb-card" style={{ padding: "10px 14px" }}>
          <div className="wb-kpi-label">{m.label}</div>
          <div className="wb-kpi-value" style={{ fontSize: 18 }}>{m.value}</div>
          <div className="wb-kpi-note">{m.note}</div>
        </div>
      ))}
    </div>
  );
}

function ApprovalArtifact({ artifactRef }: { artifactRef: string }) {
  const { navigate } = useWorkbench();
  const [decision, setDecision] = useState<DecisionItem | null>(null);

  useEffect(() => {
    let alive = true;
    fetchDecision(artifactRef)
      .then((d) => alive && setDecision(d))
      .catch(() => alive && setDecision(null));
    return () => {
      alive = false;
    };
  }, [artifactRef]);

  if (isMockApi || !decision) {
    return (
      <div className="wb-card wb-plan">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <b style={{ fontSize: 13.5 }}>审批请求：执行计划 p-2026w48-frieren</b>
          <Pill tone="orange">L2 · 预算超过 $5</Pill>
        </div>
        <div className="wb-plan-objective">
          变更范围：1 部作品（葬送的芙莉莲 第二季）、5 个任务、预计成本 $7.60、可回滚。
          提交 Decision ID + Expected Revision（rev 1）后由后端执行并返回回执。
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="wb-btn" data-variant="primary" onClick={() => navigate("inbox", { decision_id: artifactRef })}>
            去收件箱完成审批
          </button>
          <button className="wb-btn" data-variant="danger" onClick={() => navigate("inbox", { decision_id: artifactRef })}>
            驳回
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="wb-card wb-plan">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <b style={{ fontSize: 13.5 }}>审批请求：{decision.title}</b>
        <Pill tone={decision.risk_level === "L3" ? "red" : decision.risk_level === "L2" ? "orange" : "info"}>
          {decision.risk_level}
        </Pill>
      </div>
      <div className="wb-plan-objective">
        {decision.description ?? decision.title}。影响 {decision.affected_works} 部作品、
        {decision.affected_records ?? 0} 条记录{decision.rollback_available ? "，可回滚" : ""}。
        提交 Decision ID + Expected Revision（rev {decision.expected_revision ?? "—"}）后由后端执行并返回回执。
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="wb-btn" data-variant="primary" onClick={() => navigate("inbox", { decision_id: decision.id })}>
          去收件箱完成审批
        </button>
        <button className="wb-btn" data-variant="danger" onClick={() => navigate("inbox", { decision_id: decision.id })}>
          驳回
        </button>
      </div>
    </div>
  );
}

function CoverageMatrixArtifact() {
  const works = [...WORKS].sort((a, b) => (a.coverage ?? 0) - (b.coverage ?? 0)).slice(0, 5);
  return (
    <div className="wb-card" style={{ padding: "10px 14px" }}>
      {works.map((w) => (
        <div key={w.work_id} className="wb-coverage-row">
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{w.title}</span>
          <div className="wb-coverage-bar">
            <div
              className="wb-coverage-fill"
              data-warn={(w.coverage ?? 0) < 0.4 || undefined}
              style={{ width: `${Math.round((w.coverage ?? 0) * 100)}%` }}
            />
          </div>
          <span className="wb-mono" style={{ textAlign: "right", fontSize: 11.5 }}>
            {Math.round((w.coverage ?? 0) * 100)}%
          </span>
        </div>
      ))}
    </div>
  );
}

function CostBreakdownArtifact() {
  const rows = [
    { label: "06:00 窗口 · 429 失败", value: "7 次", tone: "red" as const },
    { label: "14:00 窗口 · 手动重放成功", value: "3 次", tone: "green" as const },
    { label: "05:58–06:04 并发批量任务", value: "3 个", tone: "orange" as const },
  ];
  return (
    <div className="wb-card" style={{ padding: "4px 14px" }}>
      {rows.map((r) => (
        <div key={r.label} className="wb-plan-task">
          <main>{r.label}</main>
          <Pill tone={r.tone}>{r.value}</Pill>
        </div>
      ))}
    </div>
  );
}

function renderArtifact(a: ChatArtifact) {
  const key = a.type + a.ref;
  switch (a.type) {
    case "works-table":
      return isMockApi ? <WorksTableArtifact key={key} /> : <RealArtifact key={key} type={a.type} refId={a.ref} />;
    case "plan":
      return <PlanArtifact key={key} artifactRef={a.ref} />;
    case "metric-comparison":
      return isMockApi ? <MetricComparisonArtifact key={key} /> : <RealArtifact key={key} type={a.type} refId={a.ref} />;
    case "approval":
      return <ApprovalArtifact key={key} artifactRef={a.ref} />;
    case "coverage-matrix":
      return isMockApi ? <CoverageMatrixArtifact key={key} /> : <RealArtifact key={key} type={a.type} refId={a.ref} />;
    case "cost-breakdown":
      return isMockApi ? <CostBreakdownArtifact key={key} /> : <RealArtifact key={key} type={a.type} refId={a.ref} />;
  }
}

/* —— 消息气泡 —— */

/** real 模式：SSE 事件累积（msg.live）驱动的气泡 */
function LiveBubble({ convId, msg }: { convId: string; msg: ChatMessage }) {
  const { playingId, playNonce, sendIntent, stopPlaying, retryPlaying, markDone } = useWorkbench();
  const live = msg.live;
  if (!live) return null;
  const playing = playingId === msg.id;
  const stopped = !msg.done && !playing;

  const artifacts: ReactNode[] = [
    ...(live.tools.length > 0
      ? [
          <ToolCall
            key="tools"
            items={live.tools.map((tool) => ({
              id: tool.id,
              tool: tool.name.split(".")[0],
              label: tool.label,
              status: tool.ok ? ("done" as const) : ("error" as const),
            }))}
            active={playing}
            revealCount={playing ? undefined : live.tools.length}
          />,
        ]
      : []),
    ...live.artifacts.map(renderArtifact),
  ];

  return (
    <div>
      <AgentMessage
        key={`${msg.id}-${playNonce}`}
        thinkingSteps={live.thinking}
        tokens={live.tokens}
        artifacts={artifacts}
        followUps={live.followUps}
        onFollowUp={sendIntent}
        active={playing}
        forcePhase={playing ? undefined : "done"}
        onDone={() => markDone(convId, msg.id)}
      />
      {live.error && (
        <div style={{ marginTop: 6, padding: "9px 12px", fontSize: 12, background: "var(--folio-red-tint)", color: "var(--folio-red-ink)", borderRadius: "var(--folio-radius-control)" }}>
          生成失败：{live.error}
        </div>
      )}
      <div className="wb-chat-controls" style={{ marginTop: 4 }}>
        {playing && (
          <button className="wb-btn" onClick={stopPlaying}>
            <Square aria-hidden /> 停止生成
          </button>
        )}
        {stopped && (
          <>
            <span style={{ fontSize: 11.5, color: "var(--folio-ink-3)", alignSelf: "center" }}>已停止</span>
            <button className="wb-btn" onClick={() => retryPlaying(msg.id)}>
              <RotateCcw aria-hidden /> 重试
            </button>
            <button className="wb-btn" onClick={() => markDone(convId, msg.id)}>
              <CheckCheck aria-hidden /> 标记完成
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** mock 模式：本地脚本（scriptId）驱动的气泡 */
function ScriptBubble({ convId, msg }: { convId: string; msg: ChatMessage }) {
  const {
    playingId,
    playNonce,
    sendIntent,
    stopPlaying,
    resumePlaying,
    retryPlaying,
    markDone,
  } = useWorkbench();
  const script: AgentScript | null = msg.scriptId ? scriptById(msg.scriptId) : null;
  if (!script) return null;
  const playing = playingId === msg.id;
  const stopped = !msg.done && !playing;

  return (
    <div>
      <AgentMessage
        key={`${msg.id}-${playNonce}`}
        thinkingSteps={script.thinking}
        tokens={script.tokens}
        artifacts={[
          <ToolCall
            key="tools"
            items={script.tools.map((tool, i) => ({
              id: `tool-${i}`,
              tool: tool.name.split(".")[0],
              label: tool.label,
              status: tool.ok ? ("done" as const) : ("error" as const),
            }))}
            active={playing}
            revealCount={playing ? undefined : script.tools.length}
          />,
          ...script.artifacts.map(renderArtifact),
        ]}
        followUps={script.followUps}
        onFollowUp={sendIntent}
        active={playing}
        forcePhase={playing ? undefined : "done"}
        onDone={() => markDone(convId, msg.id)}
      />
      <div className="wb-chat-controls" style={{ marginTop: 4 }}>
        {playing && (
          <button className="wb-btn" onClick={stopPlaying}>
            <Square aria-hidden /> 停止生成
          </button>
        )}
        {stopped && (
          <>
            <span style={{ fontSize: 11.5, color: "var(--folio-ink-3)", alignSelf: "center" }}>已停止</span>
            <button className="wb-btn" onClick={() => resumePlaying(msg.id)}>
              <Play aria-hidden /> 继续
            </button>
            <button className="wb-btn" onClick={() => retryPlaying(msg.id)}>
              <RotateCcw aria-hidden /> 重试
            </button>
            <button className="wb-btn" onClick={() => markDone(convId, msg.id)}>
              <CheckCheck aria-hidden /> 标记完成
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function AgentBubble(props: { convId: string; msg: ChatMessage }) {
  return props.msg.live ? <LiveBubble {...props} /> : <ScriptBubble {...props} />;
}

/* —— 页面五：AI 工作区（规格书 §7） —— */

export function ChatPage() {
  const {
    conversations,
    activeConvId,
    selectConversation,
    newConversation,
    sendIntent,
    contextTags,
  } = useWorkbench();
  const conv: Conversation | undefined = conversations.find((c) => c.id === activeConvId);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [conv?.messages.length, conv?.messages[conv.messages.length - 1]?.done]);

  return (
    <div className="wb-page">
      <PageHead title="AI 工作区" sub="与整个作品知识库直接对话 · 会话保留，页面上下文自动携带" />
      <div className="wb-chat-head">
        <Menu>
          <MenuTrigger
            className="wb-btn"
            render={(props) => (
              <button {...props} type="button">
                {conv?.title ?? "新会话"} <ChevronDown aria-hidden />
              </button>
            )}
          />
          <MenuContent className="wb-card" style={{ padding: 4, minWidth: 220 }}>
            {conversations.map((c) => (
              <MenuItem
                key={c.id}
                className="wb-btn"
                style={{ display: "flex", width: "100%", justifyContent: "space-between" }}
                onClick={() => selectConversation(c.id)}
              >
                <span>{c.title}</span>
                <span className="wb-mono" style={{ fontSize: 10.5, color: "var(--folio-ink-3)" }}>
                  {c.messages.length}
                </span>
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
        <button className="wb-btn" onClick={newConversation}>
          <Plus aria-hidden /> 新会话
        </button>
        <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--folio-ink-3)" }}>
          携带上下文：{contextTags.map((tg) => `${tg.label}·${tg.value}`).join(" / ")}
        </span>
      </div>

      {!conv || conv.messages.length === 0 ? (
        <div className="wb-chat-empty">
          <h2>从一句业务语言开始</h2>
          <p>
            不需要选择任务类型。描述你的意图，AI 会结合当前页面上下文自动编排：
            思考过程、工具调用、证据与计划都会展示在这里。
          </p>
          <div className="wb-suggest-grid">
            {SLASH_COMMANDS.map((c) => (
              <button key={c.name} className="wb-card wb-suggest" onClick={() => sendIntent(c.intent)}>
                <b>/{c.name}</b>
                {c.description}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="wb-chat-stream">
          {conv.messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="wb-user-msg">{m.text}</div>
            ) : (
              <AgentBubble key={m.id} convId={conv.id} msg={m} />
            ),
          )}
          <div ref={endRef} />
        </div>
      )}
    </div>
  );
}
