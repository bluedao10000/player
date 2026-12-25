"use client";

import { ArrowLeft, ArrowUpRight, ChatBubble, HalfMoon, MediaImage, RefreshDouble, Sparks, SunLight, ViewGrid, WarningCircle, Xmark } from "iconoir-react";
import { useEffect, useState, type ReactNode } from "react";
import { useBatch } from "./useBatch";
import { BatchDesk } from "./BatchDesk";
import { useModels } from "../primitives/ModelPicker";
import type { Episode, Mode, Pack } from "@/src/contracts/ops-types";
import { SidebarNav } from "@/components/primitives/SidebarNav";
import { PromptBar } from "@/components/primitives/PromptBar";
import { ChatThread } from "@/components/primitives/ChatThread";
import { InsightCards } from "@/components/primitives/InsightCards";
import { MorningBrief } from "./MorningBrief";
import { DiscoveryCards } from "./DiscoveryCards";
import { DiscoveryTask } from "./DiscoveryTask";
import { StudioPane } from "./StudioPane";
import { GalleryPane } from "./GalleryPane";
import { PackActions, PackBadge } from "./PackActions";
import { channelLabels, modeLabels, promptMode } from "./ops-data";
import { useBrief, useWorkspace, type SendOptions } from "./useOps";
import { useDiscovery } from "./useDiscovery";

function PanelHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return <header className="ops-panel-header"><div className="ops-panel-title">{children}</div><div className="ops-panel-actions">{actions}</div></header>;
}

function usePreferences() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);

  function toggle() {
    const root = document.documentElement;
    const next = !root.classList.contains("dark");
    root.classList.toggle("dark", next);
    setDark(next);
    try { window.localStorage.setItem("folio-ops:theme", next ? "dark" : "light"); } catch {}
  }

  return { dark, toggle };
}

function mentionedEpisode(text: string, episodes: Episode[]) {
  const matches = episodes.filter((item) => text.toLowerCase().includes(`@${item.workSlug}`) || text.includes(`@${item.workTitle}`));
  return matches.find(({ episode }) => new RegExp(`第\\s*${episode}\\s*集`).test(text)) ?? (matches.length === 1 ? matches[0] : undefined);
}

export function IceCreamHarness() {
  const preferences = usePreferences();
  const { brief, packs, issue, refresh, upsert, remove } = useBrief();
  const models = useModels();
  const workspace = useWorkspace(models.selection, upsert, remove, refresh);
  const discovery = useDiscovery();
  const batch = useBatch(models.selection, refresh);
  const [uploading, setUploading] = useState(false);
  const { mode, thread, running } = workspace;
  const working = workspace.working || uploading;
  const [collapsed, setCollapsed] = useState(false);
  const [mobilePane, setMobilePane] = useState<"primary" | "companion">("primary");
  const [draft, setDraft] = useState("");
  const [focusKey, setFocusKey] = useState(0);
  const [snapshotId, setSnapshotId] = useState<string>();
  const [galleryPackId, setGalleryPackId] = useState<string>();
  const [galleryViewKey, setGalleryViewKey] = useState(0);
  const episodes = brief?.episodes ?? [];
  const packById = new Map(packs.map((pack) => [pack.id, pack]));
  const pack = thread.packId ? packById.get(thread.packId) : undefined;
  const snapshot = snapshotId ? packById.get(snapshotId) : undefined;
  const galleryPack = galleryPackId ? packById.get(galleryPackId) : undefined;
  const records = thread.records?.packs.map((record) => packById.get(record.id) ?? record) ?? packs;
  const insightPacks = thread.insights?.packs.map((record) => packById.get(record.id) ?? record) ?? packs.filter(({ status }) => status === "PUBLISHED");
  const latestTurn = thread.turns.at(-1);
  const currentModel = models.label;
  const demo = brief?.demo || thread.session?.demo;
  const discoveryOpen = mode === "morning" && Boolean(discovery.id);
  const { navigate: navigateWorkspace } = workspace;

  useEffect(() => {
    if (discovery.id) navigateWorkspace("morning");
  }, [discovery.id, navigateWorkspace]);

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 730px)");
    const resize = () => setCollapsed(narrow.matches);
    resize();
    narrow.addEventListener("change", resize);
    return () => narrow.removeEventListener("change", resize);
  }, []);

  function focusComposer() {
    setFocusKey((value) => value + 1);
  }

  function navigate(next: Mode) {
    if (discovery.id) discovery.open();
    setMobilePane("primary");
    workspace.navigate(next);
    if (next !== "studio") void refresh();
    if (window.matchMedia("(max-width: 730px)").matches) setCollapsed(true);
  }

  function newThread() {
    if (discovery.id) discovery.open();
    setDraft("");
    setSnapshotId(undefined);
    setGalleryPackId(undefined);
    setMobilePane("primary");
    workspace.newThread();
    focusComposer();
    if (window.matchMedia("(max-width: 730px)").matches) setCollapsed(true);
  }

  const { newThread: resetWorkspace } = workspace;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setDraft("");
        setSnapshotId(undefined);
        setGalleryPackId(undefined);
        setMobilePane("primary");
        if (discovery.id) discovery.open();
        resetWorkspace();
        setFocusKey((value) => value + 1);
        if (window.matchMedia("(max-width: 730px)").matches) setCollapsed(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resetWorkspace, discovery.id, discovery.open]);

  function pickEpisode(episode: Episode) {
    workspace.chooseEpisode(episode);
    setMobilePane("primary");
    setDraft(`/pack 为 @${episode.workTitle} 第${episode.episode}集 制作双图图文包，用当集人物冲突引出和${episode.characterName}的试聊。`);
    focusComposer();
  }

  function promoteEpisode(episode: Episode) {
    discovery.open();
    workspace.newThread();
    pickEpisode(episode);
  }

  function openDiscovery(id: string) {
    workspace.navigate("morning");
    discovery.open(id);
  }

  function openPack(selected: Pack, canvas = true) {
    if (discovery.id) discovery.open();
    if (selected.piSessionId !== thread.sessionId || mode !== "studio") setDraft("");
    workspace.openPack(selected);
    setMobilePane(canvas ? "companion" : "primary");
    if (window.matchMedia("(max-width: 730px)").matches) setCollapsed(true);
  }

  function openPackById(id: string) {
    const match = packById.get(id);
    if (match) openPack(match);
  }

  function runPrompt(value: string, options: SendOptions = {}) {
    if (!models.selection || !value.trim() || running || working) return;
    const message = value.trim();
    const destination = promptMode(message, mode);
    const bareGallery = /^\/(assets|gallery)$/.test(message);
    const scope = options.pack ?? (mode === "gallery" && !bareGallery && destination === "gallery" ? galleryPack : undefined);
    const episode = options.episode ?? (!scope && !thread.episode && destination === "studio" ? mentionedEpisode(message, episodes) : undefined);
    if (bareGallery) {
      workspace.clearRecords();
      setGalleryPackId(undefined);
      setGalleryViewKey((key) => key + 1);
    }
    setMobilePane(destination === "gallery" && !bareGallery ? "companion" : "primary");
    setDraft("");
    void workspace.send(value, { ...options, pack: scope, episode: scope ? undefined : episode });
  }

  function selectGalleryPack(selected: Pack) {
    setGalleryPackId(selected.id);
    setMobilePane("companion");
  }

  function refine(instruction: string) {
    if (!pack) return;
    runPrompt(`/edit ${instruction}`, { pack, channel: pack.link.channel });
  }

  function polish(selection: string) {
    if (!pack) return;
    runPrompt("/edit 润色所选文案，突出当集的人物冲突与试聊邀请。", { pack, selection, channel: pack.link.channel });
  }

  function regenerate() {
    if (!pack || running || working) return;
    runPrompt("/pack 同题重出一版", { pack, channel: pack.link.channel, regenerate: true });
  }

  function useRecommendation(suggestion: string, source?: Pack) {
    const episode = source && episodes.find((item) => item.workSlug === source.workSlug && item.chapterSlug === source.chapterSlug);
    if (episode) workspace.chooseEpisode(episode);
    else if (source) openPack(source, false);
    else navigate("studio");
    setMobilePane("primary");
    setDraft(`/pack ${suggestion}`.slice(0, 4_000));
    focusComposer();
  }

  const themeControl = (
    <button type="button" className="ops-icon-button ops-theme" aria-label={preferences.dark ? "切换浅色" : "切换暗色"}
      title={preferences.dark ? "浅色" : "暗色"} data-testid="theme-toggle" onClick={preferences.toggle}>
      {preferences.dark ? <SunLight width={16} height={16} /> : <HalfMoon width={16} height={16} />}
    </button>
  );
  const runtime = (
    <span className="ops-runtime" title={currentModel} aria-label={`${running ? "本轮使用" : "当前创作模型"} ${currentModel}`}>
      <i data-running={running} aria-hidden="true" /><span>{currentModel}</span>
    </span>
  );
  const modeToggle = (to: "primary" | "companion", label: string, icon: ReactNode) => (
    <button type="button" className="ops-button ops-secondary ops-mobile-toggle" onClick={() => setMobilePane(to)}>{icon}{label}</button>
  );
  const subject = thread.episode ?? pack ?? latestTurn?.hooks;
  const warning = issue || brief?.warning;
  const selectingTopics = mode === "morning" && batch.tab === "topics" && batch.selected.length > 0 && !discoveryOpen;
  const [showPrompt, setShowPrompt] = useState(false);
  useEffect(() => { if (!selectingTopics) setShowPrompt(false); }, [selectingTopics]);
  const compact = selectingTopics && !working && !running && !draft && !thread.referenceIds?.length;
  const prompt = (
    <PromptBar
      mode={mode} value={draft} episodes={episodes} episode={thread.episode} subject={subject}
      attachments={thread.referenceIds ?? []} episodesWarning={warning} episodesLoading={!brief && !issue}
      channel={thread.channel} models={models}
      busy={running} disabled={working} focusKey={focusKey}
      onChange={setDraft} onEpisode={(episode) => { if (!running && !working) workspace.chooseEpisode(episode); }}
      onAttachments={workspace.chooseReferences} onUploading={setUploading}
      onChannel={workspace.chooseChannel}
      onSend={runPrompt} onStop={workspace.stop} onDetach={workspace.clearEpisode} />
  );
  const warningBanner = warning && (
    <div className="ops-warning" role={issue ? "alert" : "status"}><WarningCircle width={16} height={16} /><span>{warning}</span>
      {issue && <button type="button" onClick={() => void refresh()}><RefreshDouble width={14} height={14} />重试</button>}</div>
  );
  const galleryBlank = !galleryPack && (
    <div className="ops-chat-empty"><Sparks width={22} height={22} /><h2>查找图文包</h2>
      <button type="button" className="ops-chat-suggestion" onClick={() => runPrompt("/gallery 查找草稿图文包")}>查看草稿</button>
      <button type="button" className="ops-chat-suggestion" onClick={() => runPrompt("/gallery 查找已发布图文包")}>查看已发布图文包</button>
    </div>
  );
  const studioBlank = (
    <div className="ops-chat-empty"><Sparks width={24} height={24} />
      <h2>{pack ? "继续创作" : thread.episode ? `${thread.episode.workTitle} · 第 ${thread.episode.episode} 集` : "描述你想要的海报"}</h2>
      <p>{pack ? "告诉 Pi 你想怎么调整画面，或选中文案进行润色。" : thread.episode ? thread.episode.hook : "用自然语言描述画面，附上图片（支持粘贴或拖拽），即可生成海报与角色试聊。"}</p>
    </div>
  );
  const chatActions = { packs: packById, busy: running || working, onSave: workspace.saveChanges };
  const demoBadge = demo && <span className="ops-tag" data-tone="orange">演示</span>;
  const board = <DiscoveryCards board={discovery.board} issue={demo ? "" : discovery.issue}
    onOpen={openDiscovery} onRefresh={() => void discovery.refresh()} />;
  const taskSheet = discovery.task && discovery.board
    ? <DiscoveryTask key={discovery.task.id} task={discovery.task} mode={discovery.board.mode} actor={discovery.board.actor}
        models={models} onTask={discovery.setTask} onBack={() => discovery.open()}
        onPromotion={promoteEpisode} onRefresh={async () => {
          const result = await discovery.refresh(discovery.id);
          return result?.selected ?? result?.tasks.find(item => item.id === discovery.id);
        }} />
    : <div className="ops-discovery-thread" data-testid="discovery-deep-link">
        <button type="button" className="ops-discovery-text ops-discovery-back" onClick={() => discovery.open()}>
          <ArrowLeft width={16} height={16} />清晨简报
        </button>
        <p className="ops-discovery-notice" role="status">{discovery.issue
          || (discovery.board ? "找不到此待办，或剧集追更尚未开启。" : "正在读取邮件关联的待办…")}</p>
      </div>;

  return (
    <main className="ops-shell" data-testid="ops-shell">
      <SidebarNav mode={mode} packs={packs} activePackId={pack?.id} collapsed={collapsed} busy={running || working}
        onToggle={() => setCollapsed((value) => !value)} onNavigate={navigate} onNew={newThread} onOpen={openPack}
        onArchive={async (selected) => {
          await workspace.saveChanges([{ packId: selected.id, version: selected.version, status: "ARCHIVED" }]);
        }}
        onDelete={async (selected) => {
          const result = await workspace.deletePack(selected);
          setGalleryPackId((current) => current === selected.id ? undefined : current);
          setSnapshotId((current) => current === selected.id ? undefined : current);
          return result;
        }} />
      {!collapsed && <button type="button" className="ops-rail-backdrop" aria-label="收起侧栏" onClick={() => setCollapsed(true)} />}
      <div className="ops-stage" data-mode={mode} data-mobile-pane={mobilePane} data-split={mode === "studio" || mode === "gallery" || Boolean(mode === "insights" && snapshot)}>
        {mode === "gallery" ? (
          <>
            <section className="ops-window ops-panel ops-primary-pane" data-testid="gallery-pane">
              <PanelHeader actions={<>{demoBadge}{modeToggle("companion", "Pi 对话", <ChatBubble width={14} height={14} />)}{themeControl}</>}>
                <ViewGrid width={17} height={17} /><h2>{modeLabels.gallery}</h2>
              </PanelHeader>
              {warningBanner}
              <GalleryPane key={galleryViewKey} packs={records} selected={galleryPackId} searched={Boolean(thread.records)} pending={!brief && !issue}
                onSelect={selectGalleryPack} onReset={workspace.clearRecords} />
            </section>
            <aside className="ops-window ops-panel ops-companion-pane ops-dock" aria-label="Pi 画廊助手">
              <PanelHeader actions={<>{runtime}{modeToggle("primary", "返回画廊", <ArrowLeft width={14} height={14} />)}</>}>
                <span className="ops-pi-avatar" aria-hidden="true">π</span><h2>Pi 画廊助手</h2>
              </PanelHeader>
              {galleryPack && (
                <section className="ops-gallery-detail" aria-label={galleryPack.title}>
                  <header>
                    <div><p>{channelLabels[galleryPack.link.channel]}</p><h3>{galleryPack.title}</h3></div><PackBadge status={galleryPack.status} />
                    <button type="button" className="ops-icon-button" aria-label="关闭图文包详情" onClick={() => setGalleryPackId(undefined)}><Xmark width={16} height={16} /></button>
                  </header>
                  <PackActions key={galleryPack.id} pack={galleryPack} busy={running || working} archive onSave={workspace.saveChanges} />
                  <button type="button" className="ops-text-button ops-gallery-open" onClick={() => openPack(galleryPack)}>
                    打开双图画布 <ArrowUpRight width={14} height={14} />
                  </button>
                </section>
              )}
              <ChatThread key={workspace.key} turns={thread.turns} mode="gallery" blank={galleryBlank} onOpen={openPackById} {...chatActions} />
              <div className="ops-composer ops-composer-dock">{prompt}</div>
            </aside>
          </>
        ) : (
          <>
            <section className="ops-window ops-panel ops-primary-pane">
              <PanelHeader actions={<>{demoBadge}{mode !== "morning" && runtime}
                {mode === "studio" && modeToggle("companion", "画布", <MediaImage width={14} height={14} />)}
                {mode === "insights" && snapshot && modeToggle("companion", "快照", <MediaImage width={14} height={14} />)}
                {themeControl}</>}><h2>{modeLabels[mode]}</h2></PanelHeader>
              {warningBanner}
              {mode === "morning" && (
                <div className="ops-content-scroll" key={discoveryOpen ? discovery.id : "brief"}>{discoveryOpen ? taskSheet
                  : <MorningBrief brief={brief} packs={packs} modelLabel={currentModel} onEpisode={pickEpisode}
                    batch={<BatchDesk channel={thread.channel} onChannel={workspace.chooseChannel} batch={batch} brief={brief} packs={packs} tasks={discovery.board?.tasks ?? []}
                      models={models.selection} busy={working || running} save={workspace.saveChanges} open={openPack} openTask={openDiscovery}/>}
                    discovery={board} onGallery={() => navigate("gallery")} onInsights={() => navigate("insights")} />}</div>
              )}
              {mode === "studio" && <ChatThread key={workspace.key} turns={thread.turns} mode="studio" blank={studioBlank} onOpen={openPackById} {...chatActions} />}
              {mode === "insights" && (
                <div className="ops-content-scroll">
                  <InsightCards packs={insightPacks} filtered={Boolean(thread.insights)} demo={Boolean(demo)} dark={preferences.dark}
                    recommendation={thread.insights?.recommendation} onClear={workspace.clearInsights}
                    onOpen={(selected) => { setSnapshotId(selected.id); setMobilePane("companion"); }} onUse={useRecommendation} />
                  {thread.turns.some((turn) => turn.mode === "insights") && <ChatThread key={workspace.key} turns={thread.turns} mode="insights" onOpen={openPackById} {...chatActions} />}
                </div>
              )}
              {!discoveryOpen && <div className="ops-composer">
                {compact && <button className="batch-prompt-toggle" aria-expanded={showPrompt}
                  onClick={() => setShowPrompt(!showPrompt)}>{showPrompt ? "收起输入框" : "展开创作输入框与模型设置"}</button>}
                <div hidden={compact && !showPrompt}>{prompt}</div>
              </div>}
            </section>
            {mode === "studio" && (
              <aside className="ops-window ops-panel ops-companion-pane ops-studio" data-testid="studio-pane">
                <PanelHeader actions={modeToggle("primary", "返回对话", <ArrowLeft width={14} height={14} />)}>
                  <MediaImage width={17} height={17} /><h2>双图画布</h2>
                </PanelHeader>
                <StudioPane key={pack?.id} pack={pack} running={running} working={working}
                  onEdit={refine} onPolish={polish} onRegenerate={regenerate} onSave={workspace.saveChanges} />
              </aside>
            )}
            {mode === "insights" && snapshot && (
              <aside className="ops-window ops-panel ops-companion-pane ops-studio">
                <PanelHeader actions={<button type="button" className="ops-icon-button" aria-label="关闭图文快照" title="关闭图文快照"
                  onClick={() => { setSnapshotId(undefined); setMobilePane("primary"); }}><Xmark width={17} height={17} /></button>}>
                  <MediaImage width={17} height={17} /><h2>图文快照</h2>
                </PanelHeader>
                <StudioPane key={snapshot.id} pack={snapshot} running={false} snapshot />
              </aside>
            )}
          </>
        )}
      </div>
    </main>
  );
}
