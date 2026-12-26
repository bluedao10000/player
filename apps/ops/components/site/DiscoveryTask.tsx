import { guidance, lanes, routeReview } from "@/src/contracts/triage";
import { ArrowLeft, ArrowUpRight, Calendar, CheckCircle, MediaImage, MessageText, Sparks, WarningCircle } from "iconoir-react";
import { useEffect, useRef, useState } from "react";
import type { Board, EditorialState, Task } from "@/src/contracts/discovery";
import { ModelPicker, type Models } from "../primitives/ModelPicker";
import type { Episode } from "@/src/contracts/ops-types";
import type { DraftBody, DraftSuggestion } from "@/src/server/editor/schema";
import { shanghaiTime, sourceLink, taskRank, taskStatus, taskTitle } from "./DiscoveryCards";
import { applySuggestion, blankDraft, draftDifferences, EpisodeDraftEditor, ProseField } from "./EpisodeDraftEditor";
import { DiscoveryRequestError, editDiscovery, type EditCommand, type EditorResult, type Preview } from "./useDiscovery";

type Props = {
  task: Task; mode: Board["mode"]; actor?: string; models: Models;
  onTask(task: Task): void; onBack(): void; onPromotion(episode: Episode): void; onRefresh(): Promise<Task | undefined>;
};

function actionError(error: unknown) {
  return error instanceof DiscoveryRequestError ? error.message : "连接剧集待办失败，请重试";
}

function localAirtime(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  return new Date(Date.parse(value) + 8 * 60 * 60_000).toISOString().slice(0, 19);
}

function BoardAction({ id, children, disabled, secondary, onClick }: {
  id: string; children: React.ReactNode; disabled?: boolean; secondary?: boolean; onClick(): void;
}) {
  return <button type="button" className={`ops-button ${secondary ? "ops-secondary" : "ops-primary"}`}
    data-testid={`discovery-${id}`} disabled={disabled} onClick={onClick}>{children}</button>;
}

function TaskDetails({ task }: { task: Task }) {
  const url = sourceLink(task.sourceUrl);
  const bangumi = task.externalEpisodeId && /^[1-9]\d*$/.test(task.externalEpisodeId)
    ? `https://bgm.tv/ep/${task.externalEpisodeId}` : undefined;
  return (
    <div className="ops-discovery-details">
      {task.summary && <p>{task.summary}</p>}
      {task.japanDate && <p>日本播出日 {task.japanDate} · 国内{task.airedAt ? shanghaiTime(task.airedAt) : "尚无分集凭据"}</p>}
      {task.reason && <p>{task.reason}</p>}
      {task.status === "review" && <p>{guidance(task)}</p>}
      <div className="ops-discovery-meta">
        {task.airedAt && <span><Calendar width={14} height={14} />{shanghaiTime(task.airedAt)} · 国内播出</span>}
        {task.externalWorkId && <span>Bangumi 条目 {task.externalWorkId}</span>}
        {bangumi && bangumi !== url && <a href={bangumi} target="_blank" rel="noreferrer">
          Bangumi 正片 {task.externalEpisodeId} <ArrowUpRight width={13} height={13} />
        </a>}
        {task.rank && <span>{taskRank(task)}</span>}
        {task.work && <span>{task.work}{task.chapter ? ` / ${task.chapter}` : ""}</span>}
        {url && <a href={url} target="_blank" rel="noreferrer">
          {bangumi === url ? `Bangumi 正片 ${task.externalEpisodeId}` : task.airedAt ? "查看播出凭据" : "查看来源"}
          <ArrowUpRight width={13} height={13} />
        </a>}
      </div>
    </div>
  );
}

function Suggestion({ value, allowReading, onUse, onDismiss }: {
  value: DraftSuggestion; allowReading: boolean; onUse(): void; onDismiss(): void;
}) {
  const notes = [
    ...(allowReading ? [["导语", value.introduction], ["阅读正文", value.paragraphs?.join("\n\n")]] : []),
    ["点评", value.commentary], ["场景名", value.label], ["读者问题", value.prompt], ["开场白", value.opening],
    ["角色语气", value.disposition], ["角色处境", value.situation], ["角色目的", value.goal], ["角色顾虑", value.hesitation],
  ].filter(([, text]) => text);
  return (
    <div className="ops-discovery-suggestion" data-testid="discovery-suggestion">
      <h4>Pi 的拟稿建议</h4>
      {notes.length ? notes.map(([label, value]) => <p key={label}><strong>{label}</strong>{value}</p>)
        : <p>建议没有包含可替换的字段。</p>}
      <div className="ops-discovery-actions">
        <BoardAction id="apply" disabled={!notes.length} onClick={onUse}>采用建议</BoardAction>
        <BoardAction id="dismiss" secondary onClick={onDismiss}>收起</BoardAction>
      </div>
    </div>
  );
}

function DraftConflict({ local, latest, revision, onAdopt, onRetain }: {
  local: DraftBody; latest: DraftBody; revision: number; onAdopt(): void; onRetain(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const differences = draftDifferences(local, latest);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <section className="ops-discovery-conflict" aria-labelledby="draft-conflict-title" data-testid="discovery-conflict">
      <h3 ref={heading} tabIndex={-1} id="draft-conflict-title">对照最新稿件 · 修订 {revision}</h3>
      <p>当前修改仍在编辑器里。核对差异后选择接下来要继续编辑的稿件。</p>
      {differences.length ? <div className="ops-discovery-diff">
        {differences.map(({ section, field, local, latest }, index) => (
          <section className="ops-discovery-diff-row" key={index} data-testid="discovery-conflict-field">
            <h4>{section} · {field}</h4>
            <dl>
              <div><dt>当前修改</dt><dd>{local || "空白"}</dd></div>
              <div><dt>服务器稿件</dt><dd>{latest || "空白"}</dd></div>
            </dl>
          </section>
        ))}
      </div> : <p>当前稿件与服务器的阅读、文案和场景用语一致。</p>}
      <div className="ops-discovery-actions">
        <BoardAction id="conflict-adopt" onClick={onAdopt}>采用服务器稿件</BoardAction>
        <BoardAction id="conflict-retain" secondary onClick={onRetain}>保留当前修改并继续编辑</BoardAction>
      </div>
    </section>
  );
}

export function DiscoveryTask({ task, mode, actor, models, onTask, onBack, onPromotion, onRefresh }: Props) {
  const [airtime, setAirtime] = useState(localAirtime(task.airedAt));
  const [evidence, setEvidence] = useState("");
  const [work, setWork] = useState(task.work ?? "");
  const [external, setExternal] = useState(task.externalWorkId ?? "");
  const [editor, setEditor] = useState<EditorialState>();
  const [body, setBody] = useState<DraftBody>();
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState<{ state: EditorialState; task: Task; body: DraftBody }>();
  const [busy, setBusy] = useState<EditorCommand>();
  const [issue, setIssue] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<"publish" | "withdraw" | "bind" | "ignore">();
  const [notes, setNotes] = useState("");
  const [suggestion, setSuggestion] = useState<DraftSuggestion>();
  const [sceneId, setSceneId] = useState("");
  const [question, setQuestion] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [answeredQuestion, setAnsweredQuestion] = useState("");
  const busyRef = useRef(false);
  const current = useRef(task);
  current.current = task;

  const canAct = mode === "active" && Boolean(actor) && (!task.assignee || task.assignee === actor);
  const ownEpisode = canAct && task.assignee === actor && task.kind === "episode"
    && ["claimed", "published", "withdrawn"].includes(task.status) && Boolean(task.episode && task.work && task.chapter && task.airedAt);
  const writable = mode === "active" && Boolean(actor);
  const scene = body?.scenes?.find(value => value.id === sceneId) ?? body?.scenes?.[0];
  const needsReading = editor?.needsReading ?? (!task.hasCatalogueCopy && task.chapter === `episode-${task.episode}`);
  const blocked = Boolean(busy || conflict);

  function draftFor(next: EditorialState, fromTask: Task) {
    const requiresReading = next.needsReading ?? (!fromTask.hasCatalogueCopy && fromTask.chapter === `episode-${fromTask.episode}`);
    return next.body ? next.body as DraftBody : blankDraft(fromTask, requiresReading);
  }

  function loadState(next: EditorialState, fromTask: Task) {
    setEditor(next);
    setBody(draftFor(next, fromTask));
    setDirty(false);
    setPreview(undefined);
    setAnsweredQuestion("");
  }

  useEffect(() => {
    if (!ownEpisode) return;
    const request = new AbortController();
    const selected = current.current;
    void editDiscovery(selected, { action: "state" }, request.signal).then(result => {
      if (!request.signal.aborted && result.state) loadState(result.state, selected);
    }).catch(error => {
      if (!request.signal.aborted) setIssue(actionError(error));
    });
    return () => request.abort();
  }, [ownEpisode, task.id]);

  function changeBody(value: DraftBody) {
    setBody(value);
    setDirty(true);
    setPreview(undefined);
    setAnsweredQuestion("");
    setConfirm(undefined);
    setMessage("");
  }

  async function perform(command: EditCommand) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(command.action);
    setIssue("");
    setMessage("");
    try {
      const result = await editDiscovery(task, command, AbortSignal.timeout(60_000));
      if (result.task) onTask(result.task);
      setConfirm(undefined);
      return result;
    } catch (error) {
      setIssue(actionError(error));
    } finally {
      busyRef.current = false;
      setBusy(undefined);
    }
  }

  async function reload() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy("state");
    setIssue("");
    try {
      const selected = await onRefresh();
      if (!selected) throw new Error("Task unavailable");
      if (ownEpisode && selected.assignee === actor && ["claimed", "published", "withdrawn"].includes(selected.status)) {
        const result = await editDiscovery(selected, { action: "state" }, AbortSignal.timeout(15_000));
        if (result.state && dirty && body) {
          setConflict({ state: result.state, task: selected, body: draftFor(result.state, selected) });
          setConfirm(undefined);
          return;
        }
        if (result.state) loadState(result.state, selected);
      }
      setMessage("已读取最新待办");
    } catch (error) {
      setIssue(actionError(error));
    } finally {
      busyRef.current = false;
      setBusy(undefined);
    }
  }

  function resolveConflict(adoptLatest: boolean) {
    if (!conflict || !body) return;
    setConflict(undefined);
    if (adoptLatest) {
      loadState(conflict.state, conflict.task);
      setMessage(`已采用服务器稿件 · 修订 ${conflict.state.draftRevision}`);
    } else {
      setEditor(conflict.state);
      changeBody({
        ...body, episode: conflict.body.episode,
        regions: { ...body.regions, cn: conflict.task.airedAt ?? conflict.body.regions.cn },
      });
      setMessage(`已保留当前修改 · 保存时基于修订 ${conflict.state.draftRevision}`);
    }
  }

  async function save() {
    if (!body || !editor) return;
    const next = await perform({ action: "save", body, draftRevision: editor.draftRevision });
    if (next?.state) {
      loadState(next.state, task);
      setMessage(`已保存草稿 · 修订 ${next.state.draftRevision}`);
    }
  }

  async function checkPreview(value = "") {
    if (!editor || dirty || !scene?.id) return;
    const next = await perform({ action: "preview", draftRevision: editor.draftRevision, sceneId: scene.id, ...(value && { question: value }) });
    if (next?.preview) {
      setPreview(next.preview);
      setAnsweredQuestion(next.preview.answer ? value : "");
    }
  }

  function updateRelease(result?: EditorResult) {
    if (!result?.state) return;
    setEditor(result.state);
    setPreview(undefined);
    setAnsweredQuestion("");
    setMessage(result.state.live ? `已发布到 Folio · 修订 ${result.state.releaseRevision}` : `已从 Folio 撤回 · 修订 ${result.state.releaseRevision}`);
  }

  const lane = routeReview(task);
  const canClaim = lane !== "original" && lane !== "extra" && canAct && !task.assignee && ["pending", "review", "published", "withdrawn"].includes(task.status);
  const canIgnore = canAct && ["pending", "review", "claimed"].includes(task.status);
  const canBind = !lane && canAct && task.kind !== "episode" && ["pending", "review", "claimed"].includes(task.status);
  const canVerify = canAct && task.kind === "episode" && task.status === "review" && Boolean(task.episode && task.externalEpisodeId);
  const canTest = !blocked && Boolean(editor?.draftRevision && !dirty && scene?.id);
  const canPublish = canTest && Boolean(preview?.opening) && (!editor?.live || editor.releasedDraftRevision !== editor.draftRevision);
  const validAirtime = Boolean(airtime && Date.parse(airtime + "+08:00") <= Date.now());

  return (
    <article className="ops-discovery-thread" data-testid="discovery-detail" data-task-id={task.id} data-status={task.status}>
      <button type="button" className="ops-discovery-text ops-discovery-back" onClick={onBack} disabled={Boolean(busy)}>
        <ArrowLeft width={16} height={16} />清晨简报
      </button>
      <header className="ops-discovery-thread-title">
        <span className="ops-discovery-task-status" data-status={task.status}>{taskStatus(task)}</span>
        <h1>{taskTitle(task)}</h1>
        {task.assignee && <p>领取人 {task.assignee}</p>}
      </header>
      <div className="ops-discovery-message">
        <span className="ops-pi-avatar" aria-hidden="true">π</span>
        <div className="ops-discovery-bubble">
          <h3>{lane ? lanes[lane] : task.kind === "hot" ? "发现一个热门候选" : task.kind === "mapping" ? "需要核对作品绑定" : "本集核对资料"}</h3>
          <TaskDetails task={task} />
          {canClaim || canIgnore ? <div className="ops-discovery-actions">
            {canClaim && <BoardAction id="claim" disabled={Boolean(busy)} onClick={() => void perform({ action: "claim" })}>领取待办</BoardAction>}
            {canIgnore && <BoardAction id="ignore" secondary disabled={Boolean(busy)}
              onClick={() => setConfirm("ignore")}>忽略</BoardAction>}
          </div> : null}
          {!writable && <p className="ops-discovery-muted">{mode === "shadow" ? "试运行期间可查看待办。" : "请使用已验证的编辑账号处理待办。"}</p>}
          {writable && task.assignee && task.assignee !== actor && <p className="ops-discovery-muted">这条待办正在由 {task.assignee} 处理。</p>}
          {confirm === "ignore" && <div className="ops-discovery-confirm">
            <p>{task.kind === "hot" ? "忽略这部候选，14 天内暂停提醒。" : "忽略这条待办并停止后续提醒。"}</p>
            <div className="ops-discovery-actions">
              <BoardAction id="ignore-confirm" disabled={Boolean(busy)} onClick={() => void perform({ action: "ignore" })}>确认忽略</BoardAction>
              <BoardAction id="cancel" secondary disabled={Boolean(busy)} onClick={() => setConfirm(undefined)}>取消</BoardAction>
            </div>
          </div>}
        </div>
      </div>
      {canBind && <div className="ops-discovery-message">
        <span className="ops-pi-avatar" aria-hidden="true">π</span>
        <div className="ops-discovery-bubble" data-testid="discovery-mapping">
          <h3>{lane ? lanes[lane] : task.kind === "hot" ? "收录并追更" : "绑定对应季度"}</h3>
          <p>先确认这是同一部作品的同一季，再保存绑定。</p>
          <fieldset disabled={Boolean(busy)}>
            <div className="ops-discovery-fields">
              {!task.work && <ProseField label="Folio 作品标识" value={work} max={160} id="discovery-work"
                placeholder="例如：tidal-post-s2" onChange={setWork} />}
              {!task.externalWorkId && <ProseField label="Bangumi 条目编号" value={external} max={18} id="discovery-subject"
                placeholder="数字 ID" onChange={setExternal} />}
            </div>
            {!task.externalWorkId && <ProseField label="季度来源链接" value={evidence} id="discovery-evidence" max={2000}
              placeholder="https://bgm.tv/subject/…" onChange={setEvidence} />}
          </fieldset>
          {confirm === "bind" && <p className="ops-discovery-confirm">确认将「{task.title}」的 {work.trim()} 绑定到 Bangumi 条目 {external.trim()}。</p>}
          <div className="ops-discovery-actions">
            <BoardAction id="bind" disabled={Boolean(busy) || !work.trim() || !external.trim() || (!task.externalWorkId && !sourceLink(evidence))}
              onClick={() => {
                if (confirm !== "bind") return setConfirm("bind");
                void perform({ action: "bind", work: work.trim(), externalWorkId: external.trim(), evidenceUrl: evidence.trim() || undefined, confirmed: true });
              }}>{confirm === "bind" ? "确认绑定" : task.kind === "hot" ? "收录并追更" : "绑定对应季度"}</BoardAction>
            {confirm === "bind" && <BoardAction id="cancel" secondary disabled={Boolean(busy)} onClick={() => setConfirm(undefined)}>取消</BoardAction>}
          </div>
        </div>
      </div>}
      {!lane && task.kind === "episode" && task.status === "review" && <div className="ops-discovery-message" data-testid="discovery-review">
        <span className="ops-pi-avatar" aria-hidden="true">π</span>
        <div className="ops-discovery-bubble">
          <h3>核实国内已播时间</h3>
          {canVerify ? <>
            <p>使用能同时核对正片集数和国内播出时间的资料。</p>
            <fieldset disabled={Boolean(busy)}>
              <label className="ops-discovery-field"><span>国内播出时间（上海）</span>
                <input type="datetime-local" step="1" value={airtime} data-testid="discovery-airtime" onChange={event => setAirtime(event.target.value)} />
              </label>
              <ProseField label="国内分集证据链接" id="discovery-evidence" value={evidence} onChange={setEvidence} max={2000}
                placeholder="https://…" />
            </fieldset>
            <BoardAction id="confirm" disabled={Boolean(busy) || !validAirtime || !sourceLink(evidence)}
              onClick={() => void perform({ action: "confirm", airedAt: new Date(airtime + "+08:00").toISOString(), evidenceUrl: evidence.trim(), confirmed: true })}>
              确认为国内已播
            </BoardAction>
          </> : !task.externalEpisodeId || !task.episode
            ? <p>尚未取得可对应这一集的正片来源。</p> : <p>由领取此待办的编辑核对国内播出证据。</p>}
        </div>
      </div>}
      {ownEpisode && !editor && !issue && <p className="ops-discovery-muted" role="status">正在读取本集已保存的稿件…</p>}
      {ownEpisode && editor && body && task.chapter && <>
        <div className="ops-discovery-message">
          <span className="ops-pi-avatar" aria-hidden="true">π</span>
          <div className="ops-discovery-bubble">
            <h3>{editor.live ? "修订已发布剧集" : "准备本集文案与场景"}</h3>
            <p>{editor.draftRevision ? `已保存草稿 · 修订 ${editor.draftRevision}` : "补充阅读内容、角色开场和本集出处，保存后就能预览。"}</p>
            <details className="ops-discovery-subsection" data-testid="discovery-assist">
              <summary><Sparks width={16} height={16} />请 Pi 拟稿</summary>
              <fieldset disabled={blocked}>
                <ProseField label="当集材料" id="discovery-assist-notes" value={notes} max={10000} lines={4} onChange={setNotes}
                  placeholder="贴入你已核实的剧情和引文，可附来源说明" />
                <div className="ops-discovery-actions">
                  <ModelPicker models={models} busy={Boolean(busy)} textOnly />
                  <BoardAction id="ask-pi" disabled={!models.selection || Boolean(busy) || !notes.trim()}
                    onClick={async () => setSuggestion((await perform({ action: "assist", provider: "openai", models: models.selection, notes, body }))?.suggestion)}>
                    请 Pi 拟稿
                  </BoardAction>
                </div>
              </fieldset>
              {suggestion && !conflict && <Suggestion value={suggestion} allowReading={Boolean(body.reading)} onUse={() => {
                changeBody(applySuggestion(body, suggestion, task));
                setSuggestion(undefined);
              }} onDismiss={() => setSuggestion(undefined)} />}
            </details>
          </div>
        </div>
        <section className="ops-discovery-writing" data-testid="discovery-editor" aria-label="剧集草稿">
          <div className="ops-discovery-heading">
            <h2>本集草稿</h2><span className="ops-discovery-task-status" data-status={dirty ? "review" : "claimed"}>{dirty ? "有未保存的修改" : editor.draftRevision ? "已保存" : "新稿"}</span>
          </div>
          {conflict && <DraftConflict local={body} latest={conflict.body} revision={conflict.state.draftRevision}
            onAdopt={() => resolveConflict(true)} onRetain={() => resolveConflict(false)} />}
          <fieldset disabled={blocked}>
            <EpisodeDraftEditor work={task.work} body={body} chapter={task.chapter} onChange={changeBody} needsReading={needsReading} />
          </fieldset>
          <div className="ops-discovery-actions">
            <BoardAction id="save" disabled={blocked || (!dirty && editor.draftRevision > 0)} onClick={() => void save()}>保存草稿</BoardAction>
            <BoardAction id="preview" secondary disabled={!canTest} onClick={() => void checkPreview()}>预览已存稿</BoardAction>
          </div>
        </section>
        <div className="ops-discovery-message" data-testid="discovery-roleplay">
          <span className="ops-pi-avatar" aria-hidden="true">π</span>
          <div className="ops-discovery-bubble">
            <h3><MessageText width={17} height={17} />角色预览与试演</h3>
            {preview && (preview.introduction || body.reading?.introduction) &&
              <p className="ops-discovery-reading-preview" data-testid="discovery-reading-preview">{preview.introduction || body.reading?.introduction}</p>}
            {(body.scenes?.length ?? 0) > 1 && <label className="ops-discovery-field"><span>选择预览场景</span>
              <select value={scene?.id ?? ""} disabled={blocked} onChange={event => {
                setSceneId(event.target.value);
                setPreview(undefined);
                setConfirm(undefined);
              }}>{body.scenes?.map((item, index) => <option value={item.id} key={index}>{item.label || item.id}</option>)}</select>
            </label>}
            {preview && <div className="ops-discovery-chat-preview" aria-live="polite">
              <div><strong>{scene?.characterName || "角色"}</strong><p data-testid="discovery-opening">{preview.opening}</p></div>
              {preview.answer && <>
                <p className="ops-discovery-question">{answeredQuestion}</p>
                <div><strong>{scene?.characterName || "角色"}</strong><p data-testid="discovery-answer">{preview.answer}</p></div>
              </>}
            </div>}
            <fieldset disabled={!canTest}>
              <ProseField label="问角色一句（可选）" value={question} onChange={setQuestion} id="discovery-question" max={1500} lines={2}
                placeholder={scene?.prompt || "问一件这集里的事"} />
              <BoardAction id="try" secondary disabled={!canTest || !question.trim()} onClick={() => void checkPreview(question.trim())}>发送试演</BoardAction>
            </fieldset>
            {editor.live && <p className="ops-discovery-release"><CheckCircle width={16} height={16} />站内生效 · 修订 {editor.releaseRevision}</p>}
            {task.status === "withdrawn" && <p className="ops-discovery-notice">这集已撤回，可以修订草稿、重新预览并发布。</p>}
            <div className="ops-discovery-actions">
              <BoardAction id="publish" disabled={!canPublish} onClick={() => setConfirm("publish")}>{editor.live ? "发布更正" : "发布到 Folio"}</BoardAction>
              {editor.live && <BoardAction id="withdraw" secondary disabled={blocked} onClick={() => setConfirm("withdraw")}>撤回修订</BoardAction>}
              {editor.live && task.status === "published" && <BoardAction id="pack" secondary disabled={blocked} onClick={async () => {
                const result = await perform({ action: "promotion" });
                if (result?.episode) onPromotion(result.episode);
              }}><MediaImage width={16} height={16} />制作推广图</BoardAction>}
            </div>
            {(confirm === "publish" || confirm === "withdraw") && <div className="ops-discovery-confirm">
              <p>{confirm === "publish"
                ? `确认将草稿修订 ${editor.draftRevision} 发布到 Folio 供读者打开。`
                : `确认撤回当前修订 ${editor.releaseRevision}。读者将暂时无法打开这集。`}</p>
              <div className="ops-discovery-actions">
                {confirm === "publish" ? <BoardAction id="publish-confirm" disabled={!canPublish}
                  onClick={async () => updateRelease(await perform({ action: "publish", confirmed: true, draftRevision: editor.draftRevision, releaseRevision: editor.releaseRevision }))}>
                  确认发布</BoardAction>
                  : <BoardAction id="withdraw-confirm" disabled={Boolean(busy)}
                    onClick={async () => updateRelease(await perform({ action: "withdraw", confirmed: true, releaseRevision: editor.releaseRevision }))}>
                    确认撤回</BoardAction>}
                <BoardAction id="cancel" secondary disabled={Boolean(busy)} onClick={() => setConfirm(undefined)}>取消</BoardAction>
              </div>
            </div>}
          </div>
        </div>
      </>}
      {issue && <div className="ops-discovery-notice" role="alert">
        <WarningCircle width={16} height={16} /><p>{issue}</p>
        <button type="button" className="ops-discovery-text" data-testid="discovery-reload" onClick={() => void reload()} disabled={blocked}>
          {dirty ? "读取并对照最新稿件" : "读取最新待办"}
        </button>
      </div>}
      {busy && <p className="ops-discovery-muted" role="status">{busy === "assist" ? "Pi 正在整理材料…" : "处理中…"}</p>}
      {message && <p className="ops-discovery-release" role="status"><CheckCircle width={16} height={16} />{message}</p>}
    </article>
  );
}

type EditorCommand = EditCommand["action"];
