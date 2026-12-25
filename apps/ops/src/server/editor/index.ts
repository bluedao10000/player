import { createHash } from "node:crypto";
import type { Board, EditorialState, Task } from "../../contracts/discovery";
import { board, getTask, knowledge, updateTask, withTaskAction } from "../discovery";
import { getHooks } from "../pi/knowledge";
import { draftWithPi } from "./assist";
import { EditorError } from "./errors";
import { type DraftBody, type EditorAction } from "./schema";

function requestKey(task: Task, actor: string, name: string, input: unknown) {
  return "ops-" + createHash("sha256").update(JSON.stringify([task.id, task.version, actor, name, input])).digest("hex");
}

function ownsEpisode(task: Task, actor: string) {
  if (task.kind !== "episode" || !task.work || !task.chapter || !task.episode || !task.airedAt ||
      !["claimed", "published", "withdrawn"].includes(task.status)) {
    throw new EditorError(409, "请先领取正片待办并确认国内播出资料");
  }
  if (task.assignee !== actor) throw new EditorError(403, "请使用当前领取人的账号编辑");
  if (!(Date.parse(task.airedAt) <= Date.now())) throw new EditorError(422, "请核对本集已播出的国内时间");
  return { work: task.work, chapter: task.chapter };
}

function verifyBody(task: Task, body: DraftBody) {
  if (body.episode !== task.episode || Date.parse(body.regions.cn) !== Date.parse(task.airedAt ?? "")) {
    throw new EditorError(422, "稿件的集数或国内时间与已核对的待办不一致");
  }
  const anchors = [
    ...(body.scenes ?? []).flatMap(scene => scene.evidence ?? []),
    ...(body.editorial.facts ?? []).flatMap(item => item.evidence ?? []),
    ...(body.editorial.commentary ?? []).flatMap(item => [
      ...(item.evidence ?? []), ...(item.setupEvidence ?? []), ...(item.payoffEvidence ?? []),
    ]),
  ];
  if (anchors.some(anchor => anchor.chapter !== task.chapter)) {
    throw new EditorError(422, "请使用本集的引文和场景来源");
  }
}

async function prepareDraft(task: Task, actor: string, scope: { work: string; chapter: string }) {
  const state = await knowledge<EditorialState>("state", scope);
  if (state.needsReading && task.externalWorkId) {
    const binding = { work: scope.work, externalWorkId: task.externalWorkId, title: task.title };
    await knowledge("bind", binding, { email: actor, key: requestKey(task, actor, "episode-binding", binding) });
  }
}

export async function editorBoard(actor?: string, id?: string) {
  const view: Board = await board();
  const selected = id && view.mode !== "off" && (view.tasks.find(task => task.id === id) ?? await getTask(id));
  return { ...view, actor, ...(selected ? { selected } : {}) };
}

export async function handleEditorAction(input: EditorAction, actor: string, signal: AbortSignal) {
  if (process.env.OPS_DISCOVERY_MODE !== "active") throw new EditorError(403, "追更当前未开放编辑");
  const task = await getTask(input.id);
  if (!task) throw new EditorError(404, "找不到这条待办，可能已经归档");

  const { action, version } = input;
  const update = { id: task.id, version, actor };
  switch (action) {
    case "claim":
    case "ignore":
      return { task: await updateTask({ ...update, action }) };
    case "bind": {
      if (task.kind === "episode") throw new EditorError(422, "这条待办已绑定到剧集");
      if (task.work && input.work && task.work !== input.work ||
          task.externalWorkId && input.externalWorkId && task.externalWorkId !== input.externalWorkId) {
        throw new EditorError(422, "选择的作品或 Bangumi 条目与待办不一致");
      }
      const work = task.work ?? input.work;
      const externalWorkId = task.externalWorkId ?? input.externalWorkId;
      if (!work || !externalWorkId || (!task.externalWorkId && !input.evidenceUrl)) {
        throw new EditorError(422, "请提供当前季度的作品标识、Bangumi 条目及核对链接");
      }
      return { task: await updateTask({ ...update, action, work, externalWorkId, evidenceUrl: input.evidenceUrl }) };
    }
    case "confirm":
      if (task.kind !== "episode" || !task.episode || !task.externalEpisodeId || Date.parse(input.airedAt) > Date.now()) {
        throw new EditorError(422, "请提供已播出的国内时间和正片分集来源");
      }
      return { task: await updateTask({ ...update, action, airedAt: input.airedAt, evidenceUrl: input.evidenceUrl }) };
    case "publish":
    case "withdraw": {
      if (task.status === "ignored") throw new EditorError(409, "此待办已忽略");
      const key = requestKey({ ...task, version }, actor, action,
        action === "publish" ? [input.releaseRevision, input.draftRevision] : input.releaseRevision);
      const complete = await withTaskAction({ ...update, action, key }, async (lockedTask) => {
        const scope = ownsEpisode(lockedTask, actor);
        const options = { email: actor, key };
        const result = action === "publish"
          ? await knowledge<EditorialState>(action, { ...scope, draftRevision: input.draftRevision, releaseRevision: input.releaseRevision }, options)
          : await knowledge<EditorialState>(action, { ...scope, releaseRevision: input.releaseRevision }, options);
        return { result, releaseRevision: result.releaseRevision };
      });
      if (complete.result) return { task: complete.task, state: complete.result };
      const latest = await getTask(task.id) ?? complete.task;
      return { task: latest, state: await knowledge<EditorialState>("state", ownsEpisode(latest, actor)) };
    }
  }

  if (task.version !== version) throw new EditorError(409, "待办已更新，请刷新后重试");
  const scope = ownsEpisode(task, actor);
  switch (action) {
    case "state":
      return { state: await knowledge<EditorialState>("state", scope) };
    case "save": {
      verifyBody(task, input.body);
      const changes = { ...scope, draftRevision: input.draftRevision, body: input.body };
      return { state: await knowledge<EditorialState>("save", changes, { email: actor, key: requestKey(task, actor, action, changes) }) };
    }
    case "preview":
      await prepareDraft(task, actor, scope);
      return { preview: await knowledge<{ opening: string; introduction?: string; answer?: string }>("preview", {
        ...scope, draftRevision: input.draftRevision, sceneId: input.sceneId, question: input.question,
      }, undefined, signal) };
    case "assist":
      verifyBody(task, input.body);
      return { suggestion: await draftWithPi(task, input.provider, input.notes, input.body, signal, input.models) };
    case "promotion": {
      if (task.status !== "published" || !(await knowledge<EditorialState>("state", scope)).live) {
        throw new EditorError(409, "请先确认此剧集已在 Folio 发布");
      }
      try {
        const { highlights: _facts, conflicts: _conflicts, questions: _questions, ...episode } = await getHooks({
          workSlug: scope.work, chapterSlug: scope.chapter,
        }, signal);
        return { episode };
      } catch {
        throw new EditorError(503, "暂时无法在公开内容源读取这集，可稍后重试制作推广图");
      }
    }
  }
}
