import { createHash } from "node:crypto";
import { z } from "zod";
import type { Board, EditorialState, Task, TaskUpdate } from "../../contracts/discovery";
import { OpsError, parseOps, slug } from "../db/validation";
import { canonicalInstant, https, ingest, knowledge } from "./http";
import { discoveryMode } from "./jobs";
import { mailEnabled } from "./mail";
import type { OperatorAction } from "./persistence";
import { domesticRecord, externalId, verifiedWork } from "./sources";
import { persistence } from "./store";

export { knowledge } from "./http";
export { runDiscovery } from "./jobs";

const id = z.string().min(1).max(180).regex(/^[a-z0-9:_-]+$/u);
const actor = z.email().max(254).transform((email) => email.toLowerCase());
const version = z.number().int().positive();
const releaseRevision = version.max(2_147_483_647);
const action = z.discriminatedUnion("action", [
  z.strictObject({ id, version, actor, action: z.literal("claim") }),
  z.strictObject({ id, version, actor, action: z.literal("ignore") }),
  z.strictObject({ id, version, actor, action: z.literal("bind"), work: slug.optional(),
    externalWorkId: z.string().regex(externalId).optional(), evidenceUrl: z.string().max(2000).optional() }),
  z.strictObject({ id, version, actor, action: z.literal("confirm"),
    airedAt: z.string().max(100), evidenceUrl: z.string().max(2000) }),
  z.strictObject({ id, version, actor, action: z.literal("publish"), releaseRevision }),
  z.strictObject({ id, version, actor, action: z.literal("withdraw"), releaseRevision }),
]);

type EditorialAction = {
  id: string;
  version: number;
  actor: string;
  action: "publish" | "withdraw";
  key?: string;
};

function actionKey(value: object): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function assertActive() {
  if (discoveryMode() !== "active") throw new OpsError(403, "当前运行模式禁止编辑待办");
}

function assertOwner(task: Task, email: string, required = false) {
  if (task.assignee ? task.assignee !== email : required) {
    throw new OpsError(409, "当前操作者没有领取此待办");
  }
}

function notAvailable() {
  return new OpsError(409, "当前待办状态不支持此操作");
}

export async function board(): Promise<Board> {
  const mode = discoveryMode();
  if (mode === "off") return { mode, tasks: [], warnings: [] };
  const result = await persistence().board(mode);
  if (mode === "active" && !mailEnabled()) result.warnings.push("邮件提醒尚未启用");
  return result;
}

export async function getTask(taskId: string): Promise<Task | undefined> {
  const mode = discoveryMode();
  if (mode === "off") return undefined;
  return await persistence().task(mode, parseOps(id, taskId)) ?? undefined;
}

async function mutate<T>(
  input: OperatorAction,
  apply: (task: Task) => Promise<{ value: Task; result: T }>,
): Promise<{ task: Task; result?: T }> {
  assertActive();
  const store = persistence();
  const { task, lease } = await store.reserve(input);
  if (!lease) return { task };
  try {
    const { value, result } = await apply(task);
    delete value.autoLane;
    value.version = task.version + 1;
    value.updatedAt = new Date().toISOString();
    const updated = await store.finalize(input, lease, value);
    return { task: updated, result };
  } catch (error) {
    await store.unlock(input, lease).catch(() => {});
    throw error;
  }
}

function assertReleaseTask(task: Task, input: { actor: string; action: "publish" | "withdraw" }) {
  assertOwner(task, input.actor, true);
  if (task.kind !== "episode" || !task.work || !task.chapter || !task.episode || !task.externalWorkId) throw notAvailable();
  if (input.action === "withdraw" && task.status !== "published") throw notAvailable();
  if (input.action === "publish" &&
      (!["claimed", "published", "withdrawn"].includes(task.status) || !task.airedAt ||
        !canonicalInstant(task.airedAt) || Date.parse(task.airedAt) > Date.now() ||
        !task.sourceUrl || !https(task.sourceUrl))) throw notAvailable();
}

export async function withTaskAction<T>(
  input: EditorialAction, apply: (task: Task) => Promise<{ result: T; releaseRevision: number }>,
): Promise<{ task: Task; result?: T }> {
  const checked = parseOps(z.strictObject({
    id, version, actor, action: z.enum(["publish", "withdraw"]), key: z.string().min(1).max(200).optional(),
  }), input);
  return mutate({ ...checked, key: actionKey(checked) }, async (task) => {
    assertReleaseTask(task, checked);
    const applied = await apply(task);
    const revision = parseOps(releaseRevision, applied.releaseRevision);
    return { value: { ...task, status: checked.action === "publish" ? "published" : "withdrawn", releaseRevision: revision },
      result: applied.result };
  });
}

export async function updateTask(input: TaskUpdate): Promise<Task> {
  const event = parseOps(action, input);
  const request = { ...event, key: actionKey(event) };
  const { task } = await mutate(request, async (current) => {
    assertOwner(current, event.actor);
    const value = { ...current };
    switch (event.action) {
      case "claim": {
        if (current.status === "ignored" || current.assignee) throw notAvailable();
        value.assignee = event.actor;
        if (current.kind === "episode" && current.status === "pending") value.status = "claimed";
        break;
      }
      case "ignore": {
        if (!["pending", "review", "claimed"].includes(current.status)) throw notAvailable();
        value.status = "ignored";
        break;
      }
      case "bind": {
        if (!["mapping", "hot"].includes(current.kind) || !["pending", "review", "claimed"].includes(current.status)) {
          throw notAvailable();
        }
        if (current.work && event.work && current.work !== event.work ||
            current.externalWorkId && event.externalWorkId && current.externalWorkId !== event.externalWorkId) throw notAvailable();
        const work = current.work ?? event.work;
        const externalWorkId = current.externalWorkId ?? event.externalWorkId;
        if (!work || !externalWorkId) throw new OpsError(400, "请填写作品标识和来源条目 ID");
        if (!current.externalWorkId) {
          if (!event.evidenceUrl || !https(event.evidenceUrl)) throw new OpsError(422, "请提供 HTTPS 作品核对链接");
          let record;
          try {
            record = await verifiedWork(externalWorkId);
          } catch {
            throw new OpsError(422, "无法核实选定的 Bangumi 动画条目");
          }
          await ingest("bangumi", `episodes:${externalWorkId}`, [{ ...record, payload: { ...record.payload, editor_evidence_url: event.evidenceUrl } }]);
        }
        const bound = await knowledge<{ work: string }>("bind", { work, externalWorkId, title: current.title },
          { email: event.actor, key: request.key });
        if (bound?.work !== work) throw new OpsError(503, "内容服务未确认作品绑定");
        Object.assign(value, { work, externalWorkId, status: "published", assignee: event.actor, reason: undefined, source: "bangumi",
          sourceUrl: current.sourceUrl ?? `https://bgm.tv/subject/${externalWorkId}` });
        break;
      }
      case "confirm": {
        if (current.kind !== "episode" || current.status !== "review" ||
            !current.externalWorkId || !current.externalEpisodeId || !current.episode || !current.chapter) throw notAvailable();
        const airedAt = canonicalInstant(event.airedAt);
        const sourceUrl = https(event.evidenceUrl);
        if (!airedAt || Date.parse(airedAt) > Date.now() || !sourceUrl) {
          throw new OpsError(422, "请提供已经发生的国内播出时间和 HTTPS 分集凭据");
        }
        const record = domesticRecord(current.externalWorkId, current.externalEpisodeId, current.episode,
          airedAt, sourceUrl, "CN-editor");
        await ingest("bangumi", `episodes:${current.externalWorkId}`, [record]);
        Object.assign(value, { airedAt, sourceUrl, source: "bangumi", status: "claimed", assignee: event.actor, reason: undefined });
        break;
      }
      case "publish":
      case "withdraw": {
        assertReleaseTask(current, event);
        const state = await knowledge<EditorialState>("state", { work: current.work, chapter: current.chapter });
        if (state?.releaseRevision !== event.releaseRevision || state.live !== (event.action === "publish")) throw notAvailable();
        value.status = event.action === "publish" ? "published" : "withdrawn";
        value.releaseRevision = event.releaseRevision;
        break;
      }
    }
    return { value, result: undefined };
  });
  return task;
}
