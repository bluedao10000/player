"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  CompanionCatalogSummary,
  CompanionPackStatus,
  StoredCompanionPack,
} from "@/src/server/companion";

const statusLabel: Record<CompanionPackStatus, string> = {
  staged: "待审核 (staged)",
  approved: "已审核 (approved)",
  published: "已发布 (published)",
  rejected: "已驳回 (rejected)",
  archived: "已归档 (archived)",
};

function fmtKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function CompanionDesk() {
  const [summary, setSummary] = useState<CompanionCatalogSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/companion/packs?limit=200", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setSummary(data as CompanionCatalogSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载伴随角色目录失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const callAction = useCallback(
    async (key: string, endpoint: string, body: Record<string, unknown>, okMessage: string) => {
      setBusyKey(key);
      setError(null);
      setNotice(null);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setNotice(okMessage);
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "操作失败");
      } finally {
        setBusyKey(null);
      }
    },
    [load],
  );

  const renderQc = (pack: StoredCompanionPack) => {
    const verdict = typeof pack.qcReport?.verdict === "string" ? pack.qcReport.verdict : null;
    if (!verdict) return <span style={{ opacity: 0.6 }}>无 QC 记录</span>;
    const ok = verdict === "PASS";
    return (
      <span
        style={{
          padding: "2px 8px",
          borderRadius: 999,
          fontSize: 12,
          fontWeight: 600,
          background: ok ? "rgba(22, 163, 74, 0.16)" : "rgba(220, 38, 38, 0.16)",
          color: ok ? "#15803d" : "#b91c1c",
        }}
      >
        {verdict}
      </span>
    );
  };

  if (loading && !summary) {
    return <p style={{ padding: 24, opacity: 0.7 }}>正在加载伴随角色素材包目录…</p>;
  }

  const activePackCount = summary ? Object.keys(summary.manifest.packs).length : 0;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>伴随角色素材审核与 CDN 分发</h1>
          <p style={{ margin: "6px 0 0", fontSize: 13, opacity: 0.72 }}>
            原尺寸 8-bit RGBA 精灵图集独立发布至公共 CDN（无需重构前端），支持单角色灰度、一键停用与版本回滚。
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => void load()} disabled={loading || busyKey !== null} style={{ padding: "6px 12px" }}>
            刷新
          </button>
          {summary && summary.cdn.mode === "r2" && (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() =>
                void callAction(
                  "global",
                  "/api/companion/packs/publish",
                  {
                    action: "toggle_global",
                    enabled: !summary.manifestState.globalEnabled,
                    reason: summary.manifestState.globalEnabled ? "console pause" : "console enable",
                  },
                  summary.manifestState.globalEnabled ? "已关闭全站伴随角色 CDN 总开关" : "已开启全站伴随角色 CDN 总开关",
                )
              }
              style={{
                padding: "6px 14px",
                fontWeight: 600,
                background: summary.manifestState.globalEnabled ? "#b91c1c" : "#15803d",
                color: "#fff",
                border: "none",
                borderRadius: 6,
                cursor: "pointer",
              }}
            >
              {summary.manifestState.globalEnabled ? "紧急停用全站放量" : "开启全站 CDN 放量"}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div role="alert" style={{ padding: "10px 14px", borderRadius: 8, background: "rgba(220,38,38,0.12)", color: "#b91c1c", fontSize: 13 }}>
          {error}
        </div>
      )}
      {notice && (
        <div role="status" style={{ padding: "10px 14px", borderRadius: 8, background: "rgba(22,163,74,0.12)", color: "#15803d", fontSize: 13 }}>
          {notice}
        </div>
      )}

      {summary && (
        <>
          <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
            <div style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, opacity: 0.7 }}>{summary.cdn.mode === "local" ? "本地清单开关" : "全站 CDN 总开关"}</div>
              <div style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                {summary.manifestState.globalEnabled ? "已开启 (LIVE)" : "已关闭 (OFF)"}
              </div>
            </div>
            <div style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, opacity: 0.7 }}>本库生效角色数</div>
              <div style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>{activePackCount} 个角色</div>
            </div>
            <div style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, opacity: 0.7 }}>Manifest 版本</div>
              <div style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                v{summary.manifestState.manifestVersion}
              </div>
              <div style={{ fontSize: 11, opacity: 0.65, marginTop: 2, wordBreak: "break-all" }}>
                {summary.manifestState.manifestSha256?.slice(0, 16) || "尚未生成"}
              </div>
            </div>
            <div style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, opacity: 0.7 }}>CDN 分发目标 ({summary.cdn.mode.toUpperCase()})</div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6, wordBreak: "break-all" }}>
                {summary.cdn.targetLabel}
              </div>
            </div>
          </section>

          <Coverage key={summary.manifestState.manifestVersion} />

          <section style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 16 }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>本库发布指针 ({summary.pointers.length})</h2>
            {summary.pointers.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }}>暂无已发布角色指针。</p>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid rgba(128,128,128,0.25)" }}>
                    <th style={{ padding: "8px 6px" }}>角色键</th>
                    <th style={{ padding: "8px 6px" }}>状态</th>
                    <th style={{ padding: "8px 6px" }}>生效版本 ID</th>
                    <th style={{ padding: "8px 6px" }}>最近更新</th>
                    <th style={{ padding: "8px 6px" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.pointers.map((ptr) => (
                    <tr key={ptr.assetKey} style={{ borderBottom: "1px solid rgba(128,128,128,0.12)" }}>
                      <td style={{ padding: "8px 6px", fontFamily: "monospace" }}>{ptr.assetKey}</td>
                      <td style={{ padding: "8px 6px" }}>{ptr.enabled ? "生效中" : "已停用"}</td>
                      <td style={{ padding: "8px 6px", fontFamily: "monospace" }}>
                        {ptr.activeVersionId ? ptr.activeVersionId.slice(0, 8) : "—"}
                      </td>
                      <td style={{ padding: "8px 6px" }}>{fmtDate(ptr.updatedAt)} · {ptr.updatedBy}</td>
                      <td style={{ padding: "8px 6px", display: "flex", gap: 6 }}>
                        {ptr.enabled && (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void callAction(
                                `disable:${ptr.assetKey}`,
                                "/api/companion/packs/publish",
                                { action: "disable", assetKey: ptr.assetKey, reason: "console disable" },
                                `已停用 ${ptr.assetKey}`,
                              )
                            }
                          >
                            停用
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyKey !== null || !ptr.previousVersionId}
                          onClick={() =>
                            void callAction(
                              `rollback:${ptr.assetKey}`,
                              "/api/companion/packs/publish",
                              { action: "rollback", assetKey: ptr.assetKey, reason: "console rollback" },
                              `已回滚 ${ptr.assetKey}`,
                            )
                          }
                        >
                          回滚上一版
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 16 }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>素材包版本队列 ({summary.packs.length})</h2>
            {summary.packs.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }}>
                暂无角色素材包。可通过 <code>tools/companion-pipeline/run_batch.py stage-ops</code> 或{" "}
                <code>npm --prefix apps/ops run companion:publish</code> 提交。
              </p>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid rgba(128,128,128,0.25)" }}>
                    <th style={{ padding: "8px 6px" }}>角色</th>
                    <th style={{ padding: "8px 6px" }}>版本</th>
                    <th style={{ padding: "8px 6px" }}>规格</th>
                    <th style={{ padding: "8px 6px" }}>QC</th>
                    <th style={{ padding: "8px 6px" }}>状态</th>
                    <th style={{ padding: "8px 6px" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.packs.map((pack) => (
                    <tr key={pack.id} style={{ borderBottom: "1px solid rgba(128,128,128,0.12)" }}>
                      <td style={{ padding: "8px 6px" }}>
                        <div style={{ fontWeight: 600 }}>{pack.displayName}</div>
                        <div style={{ fontSize: 11, fontFamily: "monospace", opacity: 0.7 }}>{pack.assetKey}</div>
                      </td>
                      <td style={{ padding: "8px 6px", fontFamily: "monospace" }}>
                        <div>{pack.assetVersion}</div>
                        <div style={{ fontSize: 11, opacity: 0.65 }}>{pack.packSha256.slice(0, 12)}</div>
                      </td>
                      <td style={{ padding: "8px 6px" }}>
                        {pack.frameCount} 帧 · atlas {fmtKb(pack.atlasBytes)} · fb {fmtKb(pack.fallbackBytes)}
                      </td>
                      <td style={{ padding: "8px 6px" }}>{renderQc(pack)}</td>
                      <td style={{ padding: "8px 6px" }}>{statusLabel[pack.status]}</td>
                      <td style={{ padding: "8px 6px", display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {pack.status === "staged" && (
                          <>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() =>
                                void callAction(
                                  `approve:${pack.id}`,
                                  "/api/companion/packs/review",
                                  { versionId: pack.id, decision: "approved", note: "console approved" },
                                  `已审核通过 ${pack.assetKey}@${pack.assetVersion}`,
                                )
                              }
                            >
                              审核通过
                            </button>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() =>
                                void callAction(
                                  `reject:${pack.id}`,
                                  "/api/companion/packs/review",
                                  { versionId: pack.id, decision: "rejected", note: "console rejected" },
                                  `已驳回 ${pack.assetKey}@${pack.assetVersion}`,
                                )
                              }
                            >
                              驳回
                            </button>
                          </>
                        )}
                        {(pack.status === "approved" || pack.status === "published") && (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void callAction(
                                `publish:${pack.id}`,
                                "/api/companion/packs/publish",
                                { action: "publish", versionId: pack.id, reason: "console publish" },
                                `已发布 ${pack.assetKey}@${pack.assetVersion} 至 CDN`,
                              )
                            }
                          >
                            {pack.status === "published" ? "重新发布到指针" : "发布至 CDN"}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section style={{ border: "1px solid rgba(128,128,128,0.25)", borderRadius: 10, padding: 16 }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>近期审计日志 ({summary.recentAudit.length})</h2>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid rgba(128,128,128,0.25)" }}>
                  <th style={{ padding: "6px" }}>时间</th>
                  <th style={{ padding: "6px" }}>动作</th>
                  <th style={{ padding: "6px" }}>角色</th>
                  <th style={{ padding: "6px" }}>操作者</th>
                  <th style={{ padding: "6px" }}>原因</th>
                </tr>
              </thead>
              <tbody>
                {summary.recentAudit.map((entry) => (
                  <tr key={entry.id} style={{ borderBottom: "1px solid rgba(128,128,128,0.1)" }}>
                    <td style={{ padding: "6px" }}>{fmtDate(entry.createdAt)}</td>
                    <td style={{ padding: "6px", fontFamily: "monospace" }}>{entry.action}</td>
                    <td style={{ padding: "6px", fontFamily: "monospace" }}>{entry.assetKey || "GLOBAL"}</td>
                    <td style={{ padding: "6px" }}>{entry.actor}</td>
                    <td style={{ padding: "6px" }}>{entry.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}

type CoverageRow = { displayName: string; inCast: boolean; episode?: number; href?: string };

function Coverage() {
  const [catalog, setCatalog] = useState<{ works: string[]; count: number; enabled: boolean }>();
  const [attempt, retry] = useState(0);
  const [work, setWork] = useState("");
  const [rows, setRows] = useState<CoverageRow[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/companion/packs?coverage=" + encodeURIComponent(work), {
      signal: controller.signal, cache: "no-store",
    }).then(async response => {
      if (!response.ok) throw Error();
      const value = await response.json();
      if (!controller.signal.aborted) {
        if (work) setRows(value);
        else setCatalog(value);
      }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [work, attempt]);
  return <section className="ops-discovery-subsection">
    <h2>角色包与最近三集的对话入口</h2>
    {catalog && <p>核对清单共 {catalog.count} 个角色 · {catalog.enabled ? "已开启" : "已暂停"}</p>}
    <select aria-label="选择作品核对入口" value={work} onChange={event => {
      setRows(undefined); setError(false); setWork(event.target.value);
    }}>
      <option value="">选择作品核对入口</option>
      {catalog?.works.map(id => <option key={id} value={id}>{id}</option>)}
    </select>
    {error ? <p role="alert">暂时无法核对。<button type="button" onClick={() => {
      setError(false); retry(n => n + 1);
    }}>重试</button></p> :
      !catalog || (work && !rows) ? <p role="status">正在核对已播场景…</p> :
      rows && <ul>{rows.map(row => <li key={row.displayName}>
        <strong>{row.displayName}</strong> · {!row.inCast && "缺少目录角色 · "}
        {row.href ? <a href={row.href} target="_blank" rel="noreferrer">试聊第 {row.episode} 集 ↗</a> : "近三集未匹配，去分集编辑补充场景"}
      </li>)}</ul>}
  </section>;
}
