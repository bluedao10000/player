import { createHash, randomUUID } from "node:crypto";
import { open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { checkStoredImage, objects, signImageUpload } from "../db/objects";
import { timeouts } from "../timeouts";
import { boundedJson, isDemo, magpie, OpsError, upstreamSignal } from "./config";
import { directImageModel as model, imageRequest } from "./image-request";
import { record } from "./validation";

const taskSchema = z.object({
  id: z.uuidv4(), key: z.uuidv4(), prompt: z.string().min(1), references: z.array(z.uuid()).max(4),
});
const metadata = z.object({
  object_id: z.uuidv4(), url: z.string(), content_type: z.literal("image/png"),
  bytes: z.int().min(9).max(16 << 20), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.int().positive(), height: z.int().positive(),
});
type Task = z.infer<typeof taskSchema>;

// The session lease serializes tools. Persist the original prompt and references before
// the first billable call, so a repeated instruction can resume even after a restart.
async function reserve(file: string, prompt: string, references: string[]) {
  const task = taskSchema.parse({ id: randomUUID(), key: randomUUID(), prompt, references });
  const handle = await open(file, "wx", 0o600).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!handle) return taskSchema.parse(JSON.parse(await readFile(file, "utf8")));
  try {
    await handle.writeFile(JSON.stringify(task));
    await handle.sync();
  } finally {
    await handle.close();
  }
  return task;
}

async function verify(task: Task, value: unknown, conflict: boolean) {
  const parsed = metadata.safeParse(value);
  if (!parsed.success) throw new OpsError("图片网关返回的文件信息无效");
  const m = parsed.data;
  if (m.object_id !== task.id || m.url !== "/api/media/" + task.id ||
      m.width * m.height > 24_000_000 || Math.abs(m.width / m.height - 0.75) > 0.0075) {
    throw new OpsError("图片网关返回的对象或画幅不匹配");
  }
  await checkStoredImage(task.id, m.bytes);
  if (conflict) {
    const bytes = await objects.get(task.id);
    if (bytes.length !== m.bytes || createHash("sha256").update(bytes).digest("hex") !== m.sha256) {
      throw new OpsError("图片存储冲突，已停止保存，请核对原任务");
    }
  }
  return m.url;
}

async function deliver(base: string, key: string, task: Task, signal: AbortSignal) {
  const images = await Promise.all(task.references.map(id => objects.get(id)));
  const request = imageRequest(model, task.prompt, images, true);
  const deadline = upstreamSignal(signal, timeouts().imageMs);
  let retries = 0;
  while (true) {
    deadline.throwIfAborted();
    const signed = await signImageUpload(task.id);
    let result;
    try {
      const response = await fetch(base + "/images/" + request.path, {
        method: "POST", redirect: "error", cache: "no-store", signal: deadline, body: request.body,
        headers: {
          Authorization: "Bearer " + key, "X-Folio-Delivery": "r2-v1", "X-Folio-Object-Id": task.id,
          "X-Folio-Upload-Url": signed, "Idempotency-Key": task.key,
          ...(typeof request.body === "string" && { "Content-Type": "application/json" }),
        },
      });
      result = { status: response.status, body: record(await boundedJson(response, 4096)) };
    } catch {
      deadline.throwIfAborted();
      // A lost response can only be recovered using the original idempotency key.
    }
    if (result) {
      const { status, body } = result;
      if (status === 200 && body.model === model && Array.isArray(body.data) && body.data.length === 1) {
        return verify(task, body.data[0], false);
      }
      const error = record(body.error);
      if (status === 409 && error.code === "r2_object_conflict" && error.generated === true) {
        return verify(task, body.image, true);
      }
      if (status === 409 && error.code === "task_in_progress") {
        await delay(5000, undefined, { signal: deadline });
        continue;
      }
      if (error.retry_upload_only !== true && error.code !== "adapter_busy" && error.code !== "signature_expired") {
        console.warn("[folio-ops] Image delivery rejected", { status, objectId: task.id });
        throw new OpsError("图片直传未完成，已保留任务，请核对网关状态和用量");
      }
    }
    if (++retries > 2) throw new OpsError("图片直传中断，请在原会话重发相同指令以恢复任务");
    await delay(1000 * retries, undefined, { signal: deadline });
  }
}

export async function directCover(scope: string, prompt: string, references: string[], signal: AbortSignal) {
  const base = process.env.MAGPIE_R2_IMAGE_BASE_URL?.trim().replace(/\/$/, "");
  const directory = process.env.MAGPIE_R2_TASK_DIR?.trim();
  if (isDemo() || (!base && !directory)) return;
  const gateway = magpie();
  if (!base || !directory || gateway?.image !== model || gateway.base === base ||
      !/^http:\/\/(?:host\.docker\.internal|127\.0\.0\.1):(?:34335|3435)\/v1$/.test(base)) {
    throw new OpsError("请检查图片直传地址、任务目录和模型配置");
  }
  const file = join(directory, createHash("sha256").update(scope).digest("hex") + ".json");
  const task = await reserve(file, prompt, references);
  const mediaUrl = await deliver(base, gateway.key, task, signal);
  return {
    id: task.id, prompt: task.prompt, mediaUrl,
    complete: () => unlink(file).catch(() => console.warn("[folio-ops] Pending image record retained", { objectId: task.id })),
  };
}
