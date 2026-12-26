"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type {
  HarnessSummary,
  HarnessTaskFamily,
  ReleasePointer,
  StoredEvalRun,
} from "@/src/server/harness";
import {
  STOP_REASON_LABELS,
  aggregateHoldoutDeltas,
  aggregateTrainingDeltas,
  evaluatePromotionEligibility,
  explainEvolutionFocus,
  getMetricLabel,
  getOrderedFamilyMetrics,
  summarizePromotionBlock,
  type TraceEvolutionData,
} from "@/src/server/harness/evolution";

const familyTitle: Record<HarnessTaskFamily, string> = {
  "role-dialogue": "角色对话 (role-dialogue)",
  "story-qa": "剧情问答 (story-qa)",
};

const stateLabel: Record<ReleasePointer["state"], string> = {
  baseline: "基线 (baseline)",
  canary: "灰度中 (canary)",
  active: "全量生效 (active)",
  rolled_back: "已回滚 (rolled_back)",
};

function fmtScore(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(3);
}

function fmtDelta(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(3)}`;
}

function fmtMs(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}ms`;
}

function fmtPct(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

function formatOrderedMetrics(
  family: HarnessTaskFamily,
  values?: Record<string, number>,
  asDelta = false,
): string {
  const ordered = getOrderedFamilyMetrics(family, values);
  if (ordered.length === 0) return asDelta ? "暂无分差" : "暂无分数";
  return ordered
    .map(([k, v]) => `${getMetricLabel(k)} ${asDelta ? fmtDelta(v) : fmtScore(v)}`)
    .join(" · ");
}

function formatEvolutionSummary(evo?: TraceEvolutionData): string {
  if (!evo) return "传统单轮";
  const info = STOP_REASON_LABELS[evo.stopReason];
  return `共 ${evo.rounds.length}/${evo.maxRounds} 轮 · ${info.badge}`;
}

function overallScopeLabel(run: StoredEvalRun): string {
  return run.candidateSummary.holdoutTotal > 0 ? "训练+留出" : "仅训练";
}

function formatRoundStatus(r: { delta: Record<string, number>; blockers?: string[] }): string {
  if (Object.keys(r.delta).length === 0) return "技术故障未完成评分";
  if (r.blockers && r.blockers.length > 0) return `未达标 ${r.blockers.map(getMetricLabel).join("、")}`;
  return "训练达标";
}

export function HarnessDesk({ compact = false }: { compact?: boolean }) {
  const [summary, setSummary] = useState<HarnessSummary | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"all" | HarnessTaskFamily>("all");
  const [selectedRun, setSelectedRun] = useState<StoredEvalRun | null>(null);
  const [importDraft, setImportDraft] = useState("");
  const [canaryPct, setCanaryPct] = useState<Record<HarnessTaskFamily, number>>({
    "role-dialogue": 10,
    "story-qa": 10,
  });

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/harness/summary", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as HarnessSummary;
      setSummary(data);
      setError("");
    } catch {
      setError("Harness 指标服务暂不可用");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function inspectRun(runId: string) {
    setNotice("");
    try {
      const response = await fetch(`/api/harness/runs/${encodeURIComponent(runId)}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const { run } = (await response.json()) as { run: StoredEvalRun };
      setSelectedRun(run);
    } catch {
      setNotice(`无法读取评测记录 ${runId}`);
    }
  }

  async function submitImport() {
    if (!importDraft.trim() || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const parsed = JSON.parse(importDraft) as unknown;
      const response = await fetch("/api/harness/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      const payload = (await response.json()) as { error?: string; run?: StoredEvalRun; created?: boolean };
      if (!response.ok) {
        setNotice(payload.error || "导入失败");
      } else {
        setImportDraft("");
        setNotice(payload.created ? `已导入不可变评测记录 ${payload.run?.runId}` : `记录 ${payload.run?.runId} 已存在（幂等跳过）`);
        await load();
      }
    } catch {
      setNotice("请输入合法的 EvalArtifact JSON");
    } finally {
      setBusy(false);
    }
  }

  async function promote(family: HarnessTaskFamily, run: StoredEvalRun, pointer: ReleasePointer) {
    if (busy) return;
    const pct = canaryPct[family] || 10;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/harness/release/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskFamily: family,
          runId: run.runId,
          canaryPercent: pct,
          expectedVersion: pointer.version,
          reason: `Ops 面板灰度推进 ${run.selectedCandidateId} (${pct}%)`,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        setNotice(payload.error || "灰度推进失败");
      } else {
        setNotice(`${family} 已切至 ${run.selectedCandidateId}（${pct}%）`);
        await load();
      }
    } catch {
      setNotice("灰度推进请求失败");
    } finally {
      setBusy(false);
    }
  }

  async function rollback(family: HarnessTaskFamily, pointer: ReleasePointer) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/harness/release/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskFamily: family,
          expectedVersion: pointer.version,
          reason: `Ops 面板手动回滚至 ${pointer.previousCandidateId}`,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        setNotice(payload.error || "回滚失败");
      } else {
        setNotice(`${family} 已回滚至上一指针 ${pointer.previousCandidateId}（Artifact 保留）`);
        await load();
      }
    } catch {
      setNotice("回滚请求失败");
    } finally {
      setBusy(false);
    }
  }

  const runs = (summary?.recentRuns ?? []).filter((r) => filter === "all" || r.taskFamily === filter);

  return (
    <section className="newsroom" data-testid="harness-desk" aria-label="FolioHarness 指标与灰度面板">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h2>
          FolioHarness 评测与灰度　
          <small>独立 harness 数据域 · 仅限运营访问</small>
        </h2>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" disabled={busy} onClick={() => void load()}>刷新</button>
          {compact && (
            <Link href="/harness" style={{ fontSize: 13, textDecoration: "underline" }}>
              打开完整面板
            </Link>
          )}
        </div>
      </div>

      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      {summary && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12, marginTop: 8 }}>
            {(["role-dialogue", "story-qa"] as const).map((family) => {
              const item = summary.families[family];
              const p = item.pointer;
              const latest = item.latestRun;
              const eligibility = latest ? evaluatePromotionEligibility(latest) : null;
              const canPromoteLatest = Boolean(latest && eligibility?.allowed);
              const latestEvo = latest?.traceSummary.evolution;
              const latestStopInfo = latestEvo ? STOP_REASON_LABELS[latestEvo.stopReason] : null;
              const latestHoldout = latest ? aggregateHoldoutDeltas(latest) : null;
              return (
                <div
                  key={family}
                  className="edition-row"
                  data-testid={`harness-family-${family}`}
                  style={{ display: "grid", gap: 6, padding: 12, borderRadius: 10 }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <strong>{familyTitle[family]}</strong>
                    <span className="ops-tag" data-tone={p.state === "canary" ? "orange" : p.state === "active" ? "green" : "blue"}>
                      {stateLabel[p.state]} {p.canaryPercent > 0 ? `· ${p.canaryPercent}%` : ""}
                    </span>
                  </div>
                  <small>
                    当前指针 <code>{p.activeCandidateId}</code>　·　上一指针 <code>{p.previousCandidateId}</code>　·　v{p.version}
                  </small>
                  {item.activeHoldoutBlock && (
                    <div role="alert" data-testid="active-holdout-warning">
                      当前指针关联的评测 <code>{p.activeRunId}</code> 未通过独立留出校验。
                      {item.activeHoldoutBlock}。控制器刷新后读者端使用基线，面板比例不代表实际流量。
                      请先回滚并确认基线流量为 100%，再重新评测和灰度。
                    </div>
                  )}
                  <small>
                    回滚阈值 错误率 &gt; {fmtPct(p.thresholds.maxErrorRate)} · 超时率 &gt; {fmtPct(p.thresholds.maxTimeoutRate)} · 质量回归 &gt; {fmtScore(p.thresholds.maxQualityRegression)}
                  </small>
                  <small>
                    累计预发运行 {item.totalRuns}（双门通过 {item.passedRuns}）
                  </small>
                  {latest ? (
                    <div style={{ fontSize: 12, display: "grid", gap: 4 }}>
                      <div>
                        最近运行 <code>{latest.runId}</code> · 末轮方案 <code>{latest.selectedCandidateId}</code>
                      </div>
                      <div>
                        质量门禁 <b>{latest.qualityGateStatus}</b> · 预发门禁 <b>{latest.stagingStatus}</b> · {formatEvolutionSummary(latestEvo)}
                      </div>
                      {latestEvo && latestStopInfo && (
                        <div style={{ padding: "6px 8px", borderRadius: 6, background: "rgba(128,128,128,0.08)", display: "grid", gap: 3 }}>
                          <div>
                            <b>训练优化</b> · {latestStopInfo.detail}
                          </div>
                          {latestEvo.rounds.map((r) => (
                            <div key={r.round}>
                              第 {r.round} 轮（{explainEvolutionFocus(r.focus)}）{" "}
                              {Object.keys(r.delta).length === 0
                                ? "无训练分差"
                                : formatOrderedMetrics(family, r.delta, true)}{" "}
                              · {formatRoundStatus(r)}
                            </div>
                          ))}
                        </div>
                      )}
                      <div>
                        <b>已评样本整体（{overallScopeLabel(latest)}）</b>{" "}
                        {latest.candidateSummary.completed === 0 ? (
                          <span>无有效评分（失败 {latest.candidateSummary.errors}/{latest.candidateSummary.total}）</span>
                        ) : (
                          <>
                            综合分 {fmtScore(latest.metrics.candidateComposite)}（{fmtDelta(latest.metrics.compositeDelta)}） ·{" "}
                            {formatOrderedMetrics(family, latest.metrics.candidate, false)}
                          </>
                        )}
                      </div>
                      <div>
                        <b>最终留出复核</b>{" "}
                        {latestHoldout?.status === "not_run" ? (
                          <span>未跑留出（0 条）</span>
                        ) : latestHoldout?.status === "complete" ? (
                          <>
                            已跑 {latestHoldout.actualHoldoutCases} 条 · 综合分差 {fmtDelta(latestHoldout.compositeDelta)} ·{" "}
                            {formatOrderedMetrics(family, latestHoldout.metricDelta, true)}
                          </>
                        ) : (
                          <span>
                            留出明细未齐全（记录 {latestHoldout?.actualHoldoutCases ?? 0}/{latestHoldout?.expectedHoldout ?? 0} 条，异常 {latest.candidateSummary.holdoutErrors}），暂不展示留出分差
                          </span>
                        )}
                      </div>
                      <div>
                        响应耗时 首字均值 {fmtMs(latest.latency.candidate.ttft.avgMs)} / P95 {fmtMs(latest.latency.candidate.ttft.p95Ms)} · 全程均值 {fmtMs(latest.latency.candidate.total.avgMs)} / P95 {fmtMs(latest.latency.candidate.total.p95Ms)}
                      </div>
                      {!canPromoteLatest && (
                        <div style={{ opacity: 0.8 }}>
                          当前不可放量 · {summarizePromotionBlock(latest)}
                        </div>
                      )}
                    </div>
                  ) : (
                    <small>尚未导入预发评测记录。</small>
                  )}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 4 }}>
                    <label style={{ fontSize: 12 }}>
                      灰度比例{" "}
                      <select
                        aria-label={`${family} 灰度比例`}
                        value={canaryPct[family]}
                        disabled={busy}
                        onChange={(e) => setCanaryPct((prev) => ({ ...prev, [family]: Number(e.target.value) }))}
                      >
                        <option value={5}>5%</option>
                        <option value={10}>10%</option>
                        <option value={25}>25%</option>
                        <option value={50}>50%</option>
                        <option value={100}>100%</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={busy || !canPromoteLatest || !latest}
                      onClick={() => latest && void promote(family, latest, p)}
                    >
                      推进最近通过 Run
                    </button>
                    <button
                      type="button"
                      disabled={busy || (p.state === "baseline" && p.activeCandidateId === "baseline")}
                      onClick={() => void rollback(family, p)}
                    >
                      回滚至上一指针
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <details open={!compact} style={{ marginTop: 10 }}>
            <summary>评测记录列表（{runs.length}）</summary>
            <div style={{ margin: "8px 0", display: "flex", gap: 8, alignItems: "center" }}>
              <select aria-label="按任务族筛选" value={filter} onChange={(e) => setFilter(e.target.value as "all" | HarnessTaskFamily)}>
                <option value="all">全部任务族</option>
                <option value="role-dialogue">role-dialogue</option>
                <option value="story-qa">story-qa</option>
              </select>
            </div>
            {runs.length === 0 ? (
              <p>暂无已导入的评测记录。</p>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid currentColor" }}>
                      <th style={{ padding: "6px 8px" }}>运行编号</th>
                      <th style={{ padding: "6px 8px" }}>任务族</th>
                      <th style={{ padding: "6px 8px" }}>末轮方案</th>
                      <th style={{ padding: "6px 8px" }}>训练优化</th>
                      <th style={{ padding: "6px 8px" }}>已评整体综合分</th>
                      <th style={{ padding: "6px 8px" }}>留出复核</th>
                      <th style={{ padding: "6px 8px" }}>首字 / 全程 P95</th>
                      <th style={{ padding: "6px 8px" }}>门禁状态</th>
                      <th style={{ padding: "6px 8px" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.slice(0, compact ? 5 : 30).map((r) => {
                      const holdout = aggregateHoldoutDeltas(r);
                      return (
                        <tr key={r.runId} style={{ borderBottom: "1px solid rgba(128,128,128,0.2)" }}>
                          <td style={{ padding: "6px 8px" }}><code>{r.runId}</code></td>
                          <td style={{ padding: "6px 8px" }}>{r.taskFamily}</td>
                          <td style={{ padding: "6px 8px" }}><code>{r.selectedCandidateId}</code></td>
                          <td style={{ padding: "6px 8px" }}>
                            {formatEvolutionSummary(r.traceSummary.evolution)}
                          </td>
                          <td style={{ padding: "6px 8px" }}>
                            {r.candidateSummary.completed === 0
                              ? "无有效评分"
                              : `${fmtScore(r.metrics.candidateComposite)} (${fmtDelta(r.metrics.compositeDelta)}) · ${overallScopeLabel(r)}`}
                          </td>
                          <td style={{ padding: "6px 8px" }}>
                            {holdout.status === "not_run"
                              ? "未跑留出 (0)"
                              : holdout.status === "complete"
                                ? `已跑 ${holdout.actualHoldoutCases} · ${fmtDelta(holdout.compositeDelta)}`
                                : `明细未全 (${holdout.actualHoldoutCases}/${holdout.expectedHoldout})`}
                          </td>
                          <td style={{ padding: "6px 8px" }}>
                            {fmtMs(r.latency.candidate.ttft.p95Ms)} / {fmtMs(r.latency.candidate.total.p95Ms)}
                          </td>
                          <td style={{ padding: "6px 8px" }}>
                            {r.qualityGateStatus} / {r.stagingStatus}
                          </td>
                          <td style={{ padding: "6px 8px" }}>
                            <button type="button" onClick={() => void inspectRun(r.runId)}>详情</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </details>

          {selectedRun && (() => {
            const evo = selectedRun.traceSummary.evolution;
            const stopInfo = evo ? STOP_REASON_LABELS[evo.stopReason] : null;
            const promo = evaluatePromotionEligibility(selectedRun);
            const holdout = aggregateHoldoutDeltas(selectedRun);
            const training = aggregateTrainingDeltas(selectedRun);
            return (
              <div className="edition-row" data-testid="harness-run-detail" style={{ marginTop: 10, padding: 12, borderRadius: 10, display: "grid", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>运行详情 {selectedRun.runId} · {familyTitle[selectedRun.taskFamily]}</strong>
                  <button type="button" onClick={() => setSelectedRun(null)}>关闭</button>
                </div>
                <p style={{ fontSize: 12, margin: 0 }}>
                  清单摘要 <code>{selectedRun.manifestHash.slice(0, 16)}…</code> · 训练集摘要 <code>{selectedRun.trainingHash.slice(0, 16)}…</code> · 产物校验 <code>{selectedRun.artifactSha256.slice(0, 16)}…</code>
                </p>
                <p style={{ fontSize: 12, margin: 0 }}>
                  策略 {selectedRun.candidateConfig.strategy} · 模型 {selectedRun.candidateConfig.model || "—"} · 对比结果 {selectedRun.pairwise.winner}（提升 {selectedRun.pairwise.casesImproved} / 持平 {selectedRun.pairwise.casesTied} / 回退 {selectedRun.pairwise.casesRegressed}）
                </p>
                <p style={{ fontSize: 12, margin: 0 }}>
                  发布判定 <b>{promo.allowed ? "可放量" : "禁止放量"}</b> · {summarizePromotionBlock(selectedRun)}（训练、整体、留出及技术门禁均影响发布）
                </p>

                <div data-testid="evolution-detail" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: "rgba(128,128,128,0.08)", display: "grid", gap: 6 }}>
                  <strong>第 1 步 训练集自动优化（相对基线均值分差）</strong>
                  {Object.keys(training).length > 0 && (
                    <div>最终候选训练各维分差 {formatOrderedMetrics(selectedRun.taskFamily, training, true)}</div>
                  )}
                  {evo && stopInfo ? (
                    <>
                      <div>
                        共执行 <b>{evo.rounds.length} / {evo.maxRounds} 轮</b> · 停止结果 <b>{stopInfo.badge}</b> · {stopInfo.detail}
                      </div>
                      <div style={{ display: "grid", gap: 6 }}>
                        {evo.rounds.map((r, idx) => {
                          const isLast = idx === evo.rounds.length - 1;
                          const emptyDelta = Object.keys(r.delta).length === 0;
                          return (
                            <div
                              key={r.round}
                              style={{ padding: 8, borderRadius: 6, border: "1px solid rgba(128,128,128,0.22)", display: "grid", gap: 3 }}
                            >
                              <div>
                                <b>第 {r.round} 轮</b> · 方案 <code>{r.candidateId}</code>
                                {r.parentCandidateId ? <> · 承接 <code>{r.parentCandidateId}</code></> : <> · 初始轮</>}
                                {isLast ? <> · <b>末轮方案</b></> : null}
                              </div>
                              <div>
                                调整重点 {explainEvolutionFocus(r.focus)}
                              </div>
                              <div>
                                训练分差{" "}
                                {emptyDelta
                                  ? "无训练分差"
                                  : formatOrderedMetrics(selectedRun.taskFamily, r.delta, true)}
                              </div>
                              <div>
                                本轮状态 {formatRoundStatus(r)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div>该记录为传统单轮评测，不包含自动优化轮次。</div>
                  )}
                </div>

                <div data-testid="overall-detail" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: "rgba(128,128,128,0.06)", display: "grid", gap: 4 }}>
                  <strong>已评样本整体（{overallScopeLabel(selectedRun)} · 完成 {selectedRun.candidateSummary.completed}/{selectedRun.candidateSummary.total}）</strong>
                  {selectedRun.candidateSummary.completed === 0 ? (
                    <div>候选样本全部失败，无有效整体评分。</div>
                  ) : (
                    <>
                      <div>
                        整体综合分 {fmtScore(selectedRun.metrics.candidateComposite)}（相对基线 {fmtDelta(selectedRun.metrics.compositeDelta)}）
                      </div>
                      <div>
                        整体各维得分 {formatOrderedMetrics(selectedRun.taskFamily, selectedRun.metrics.candidate, false)}
                      </div>
                      <div>
                        整体各维分差 {formatOrderedMetrics(selectedRun.taskFamily, selectedRun.metrics.delta, true)}
                      </div>
                    </>
                  )}
                </div>

                <div data-testid="holdout-detail" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: "rgba(128,128,128,0.06)", display: "grid", gap: 4 }}>
                  <strong>第 2 步 最终留出复核（仅留出样本）</strong>
                  {selectedRun.fixtureSetId === "role-dialogue-v2" && (
                    <div>独立留出要求共情均值严格提升，其他四维均值及每条用例的综合分均不退步。</div>
                  )}
                  {holdout.status === "not_run" ? (
                    <div>本次未跑留出复核（0 条留出样本），记录仅留档，不可放量。</div>
                  ) : holdout.status === "complete" ? (
                    <>
                      <div>
                        留出样本 {holdout.actualHoldoutCases} 条 · 异常 {selectedRun.candidateSummary.holdoutErrors} · 留出综合分差 {fmtDelta(holdout.compositeDelta)}
                      </div>
                      <div>
                        留出各维分差 {formatOrderedMetrics(selectedRun.taskFamily, holdout.metricDelta, true)}
                      </div>
                    </>
                  ) : (
                    <div>
                      留出样本明细未齐全（已记录 {holdout.actualHoldoutCases}/{holdout.expectedHoldout} 条，异常 {selectedRun.candidateSummary.holdoutErrors}），暂不展示留出分差。
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {!compact && (
            <details style={{ marginTop: 10 }}>
              <summary>导入不可变 Staging Artifact JSON</summary>
              <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                <textarea
                  aria-label="评测 Artifact JSON"
                  rows={6}
                  value={importDraft}
                  onChange={(e) => setImportDraft(e.target.value)}
                  placeholder='粘贴 staging_eval.go 产出的 folio-harness-artifact/v1 JSON'
                  style={{ width: "100%", fontFamily: "monospace", fontSize: 12, padding: 8 }}
                />
                <div>
                  <button type="button" disabled={busy || !importDraft.trim()} onClick={() => void submitImport()}>
                    校验并导入 Artifact
                  </button>
                </div>
              </div>
            </details>
          )}

          <details style={{ marginTop: 10 }}>
            <summary>灰度与发布审计记录（{summary.recentAudit.length}）</summary>
            {summary.recentAudit.length === 0 ? (
              <p>暂无审计记录。</p>
            ) : (
              summary.recentAudit.map((entry) => (
                <p key={entry.id} style={{ fontSize: 12 }}>
                  {new Date(entry.createdAt).toLocaleString("zh-CN")} · <b>{entry.action}</b> · {entry.taskFamily} ·{" "}
                  <code>{entry.fromCandidateId ?? "—"}</code> → <code>{entry.toCandidateId}</code> ({entry.toCanaryPercent}%) · {entry.actor} · {entry.reason}
                </p>
              ))
            )}
          </details>
        </>
      )}
    </section>
  );
}
