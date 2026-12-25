"use client";

import { Archive, ChatBubble, GraphUp, LayoutLeft, MediaImage, Plus, SunLight, Trash, ViewGrid } from "iconoir-react";
import { useState } from "react";
import type { Mode, Pack } from "@/src/contracts/ops-types";
import { channelLabels, modeLabels, packName } from "../site/ops-data";

const nav = [
  { key: "morning", icon: SunLight, tone: "blue" },
  { key: "studio", icon: MediaImage, tone: "green" },
  { key: "gallery", icon: ViewGrid, tone: "purple" },
  { key: "insights", icon: GraphUp, tone: "orange" },
] as const;

export function SidebarNav({
  mode, packs, activePackId, collapsed, busy = false, onToggle, onNavigate, onNew, onOpen, onArchive, onDelete,
}: {
  mode: Mode; packs: Pack[]; activePackId?: string; collapsed: boolean; busy?: boolean;
  onToggle(): void; onNavigate(mode: Mode): void; onNew(): void; onOpen(pack: Pack): void;
  onArchive?(pack: Pack): Promise<void>;
  onDelete?(pack: Pack): Promise<{ failedObjectIds: string[] }>;
}) {
  const [confirmingId, setConfirmingId] = useState<string>();
  const [pendingId, setPendingId] = useState<string>();
  const [error, setError] = useState("");
  const recentPacks = packs.filter((pack) => pack.status !== "ARCHIVED").slice(0, 12);

  async function handleArchive(pack: Pack) {
    if (!onArchive || busy || pendingId) return;
    setError("");
    setPendingId(pack.id);
    try {
      await onArchive(pack);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法归档图文包");
    } finally {
      setPendingId(undefined);
    }
  }

  async function handleDelete(pack: Pack) {
    if (!onDelete || busy || pendingId) return;
    setError("");
    setPendingId(pack.id);
    try {
      const result = await onDelete(pack);
      setConfirmingId(undefined);
      if (result.failedObjectIds.length) {
        setError(`已删除数据库记录，但 ${result.failedObjectIds.length} 张图片删除失败：${result.failedObjectIds.join("、")}`);
      }
    } catch (cause) {
      setConfirmingId(undefined);
      setError(cause instanceof Error ? cause.message : "无法删除图文包");
    } finally {
      setPendingId(undefined);
    }
  }

  const disabled = busy || Boolean(pendingId);

  return (
    <aside className={`ops-sidebar ops-window${collapsed ? " is-collapsed" : ""}`} aria-label="Folio Ops 工作视图">
      <div className="ops-sidebar-brand">
        <span className="ops-monogram" aria-hidden="true" />
        <div className="ops-sidebar-copy"><strong>Folio Ops</strong><small>时光视觉工作台</small></div>
        <button type="button" className="ops-icon-button ops-sidebar-toggle" onClick={onToggle}
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"} aria-expanded={!collapsed} title={collapsed ? "展开侧栏" : "收起侧栏"}>
          <LayoutLeft width={16} height={16} />
        </button>
      </div>
      <button type="button" className="ops-new-button" aria-label="新建会话" onClick={onNew} title="新建会话 (Ctrl / ⌘ + K)">
        <Plus width={17} height={17} /> <span className="ops-sidebar-copy">新建会话</span><kbd className="ops-sidebar-copy">⌘ K</kbd>
      </button>
      <nav className="ops-nav" aria-label="工作视图">
        {nav.map(({ key, icon: Icon, tone }) => (
          <button type="button" key={key} data-testid={`mode-${key}`} data-tone={tone} className="ops-nav-button" aria-current={mode === key ? "page" : undefined}
            onClick={() => onNavigate(key)} aria-label={modeLabels[key]} title={modeLabels[key]}>
            <Icon width={17} height={17} aria-hidden="true" /><span className="ops-sidebar-copy">{modeLabels[key]}</span>
          </button>
        ))}
      </nav>
      <div className="ops-recents">
        <h2>最近图文包</h2>
        {error && <p className="ops-recent-error" role="alert">{error}</p>}
        {recentPacks.length ? recentPacks.map((pack) => {
          const active = mode === "studio" && pack.id === activePackId;
          const confirming = confirmingId === pack.id;
          return (
            <div key={pack.id} className="ops-recent-row" data-active={active || undefined} data-confirming={confirming || undefined}>
              {confirming ? (
                <div className="ops-recent-confirm" role="group" aria-label={`确认删除「${pack.title}」`}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !disabled) {
                      setConfirmingId(undefined);
                      setError("");
                    }
                  }}>
                  <span>删除「{pack.title}」？同步删除数据库和图片</span>
                  <div>
                    <button type="button" className="ops-recent-confirm-delete" data-testid="recent-pack-confirm-delete"
                      disabled={disabled} onClick={() => void handleDelete(pack)}>
                      {pendingId === pack.id ? "删除中…" : "确认删除"}
                    </button>
                    <button type="button" className="ops-recent-confirm-cancel" disabled={disabled}
                      onClick={() => { setConfirmingId(undefined); setError(""); }}>取消</button>
                  </div>
                </div>
              ) : (
                <>
                  <button type="button" className="ops-recent" data-testid="recent-pack" aria-current={active ? "true" : undefined}
                    onClick={() => onOpen(pack)} title={`${pack.title} · ${channelLabels[pack.link.channel]}`}>
                    <ChatBubble width={15} height={15} aria-hidden="true" />
                    <span><strong>{pack.title}</strong><small>{packName(pack)}</small></span>
                  </button>
                  {(onArchive || onDelete) && (
                    <div className="ops-recent-actions">
                      {onArchive && pack.status !== "RETURNED" && (
                        <button type="button" className="ops-recent-action" data-testid="recent-pack-archive"
                          aria-label={`归档「${pack.title}」`} title="归档（归档后可在视觉画廊查看）"
                          disabled={disabled} onClick={() => void handleArchive(pack)}>
                          <Archive width={13} height={13} />
                        </button>
                      )}
                      {onDelete && (
                        <button type="button" className="ops-recent-action is-danger" data-testid="recent-pack-delete"
                          aria-label={`删除「${pack.title}」`} title="删除（同步删除数据库和图片）"
                          disabled={disabled} onClick={() => { setError(""); setConfirmingId(pack.id); }}>
                          <Trash width={13} height={13} />
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        }) : <p className="ops-recent-zero">{packs.length ? "还没有未归档图文包" : "还没有图文包"}</p>}
      </div>
      <div className="ops-sidebar-foot ops-sidebar-copy"><span className="ops-pi-avatar" aria-hidden="true">π</span> Pi Agent</div>
    </aside>
  );
}
