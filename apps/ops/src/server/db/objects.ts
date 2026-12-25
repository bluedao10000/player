import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import type { ObjectStore } from "../../contracts/ops-types";
import { OpsError, parseOps, uuid } from "./validation";

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxBytes = 22 * 1024 * 1024;

function directory(): string {
  return path.resolve(process.env.OPS_DATA_DIR ?? ".ops-data", "objects");
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function validPng(bytes: Buffer): boolean {
  return bytes.length > pngMagic.length && bytes.length <= maxBytes
    && bytes.subarray(0, pngMagic.length).equals(pngMagic);
}

function unavailable(): OpsError {
  return new OpsError(503, "图片存储暂不可用");
}

function missing(): OpsError {
  return new OpsError(404, "图片不存在");
}

function conflict(): OpsError {
  return new OpsError(409, "图片标识已使用");
}

export function mediaObjectId(mediaUrl: string | undefined): string {
  const match = /^\/api\/media\/([^/]+)$/.exec(mediaUrl ?? "");
  return parseOps(uuid, match?.[1]);
}

function configuredR2() {
  const account = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET_NAME?.trim();
  if (!account && !accessKeyId && !secretAccessKey && !bucket && process.env.OPS_DEMO === "1") return null;
  if (!account || !/^[a-z0-9]{1,63}$/i.test(account) || !accessKeyId || !secretAccessKey
    || !bucket || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw unavailable();
  }
  const url = `https://${account}.r2.cloudflarestorage.com/${bucket}/media/`;
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto", retries: 0 });
  return { url, client };
}

type R2Config = NonNullable<ReturnType<typeof configuredR2>>;

async function requestR2(r2: R2Config, id: string, init?: RequestInit): Promise<Response> {
  try {
    return await r2.client.fetch(`${r2.url}${id}.png`, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw unavailable();
  }
}

async function readR2(r2: R2Config, id: string): Promise<Buffer> {
  const response = await requestR2(r2, id);
  if (!response.ok || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw response.status === 404 ? missing() : unavailable();
  }
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw unavailable();
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks, length);
    if (!validPng(bytes)) throw unavailable();
    return bytes;
  } catch {
    await reader.cancel().catch(() => {});
    throw unavailable();
  } finally {
    reader.releaseLock();
  }
}

async function writeR2(r2: R2Config, id: string, bytes: Buffer<ArrayBuffer>): Promise<void> {
  const response = await requestR2(r2, id, {
    method: "PUT",
    body: bytes,
    headers: {
      // Next reconstructs a signed Request with a stream body. R2 rejects chunked PUTs.
      "content-length": String(bytes.byteLength),
      "content-type": "image/png",
      "if-none-match": "*",
      "x-amz-content-sha256": createHash("sha256").update(bytes).digest("hex"),
    },
  });
  await response.body?.cancel().catch(() => {});
  if (response.status === 412) {
    if (!bytes.equals(await readR2(r2, id))) throw conflict();
  } else if (!response.ok) {
    console.warn("[folio-ops] R2 PUT rejected", { status: response.status, objectId: id });
    throw unavailable();
  }
}

async function removeR2(r2: R2Config, id: string): Promise<void> {
  const response = await requestR2(r2, id, { method: "DELETE" });
  await response.body?.cancel().catch(() => {});
  if (response.ok || response.status === 404) return;
  console.warn("[folio-ops] R2 DELETE rejected", { status: response.status, objectId: id });
  throw unavailable();
}

async function readLocal(id: string): Promise<Buffer> {
  try {
    const bytes = await readFile(path.join(directory(), `${id}.png`));
    if (!validPng(bytes)) throw unavailable();
    return bytes;
  } catch (error) {
    if (isErrno(error, "ENOENT")) throw missing();
    throw error;
  }
}

async function writeLocal(id: string, bytes: Buffer): Promise<void> {
  const dir = directory();
  const destination = path.join(dir, `${id}.png`);
  const temporary = path.join(dir, `.${randomUUID()}.tmp`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    try {
      await link(temporary, destination);
    } catch (error) {
      if (!isErrno(error, "EEXIST")) throw error;
      if (!bytes.equals(await readLocal(id))) throw conflict();
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function signImageUpload(id: string) {
  const r2 = configuredR2();
  if (!r2 || process.env.R2_BUCKET_NAME?.trim() !== "folio-ops-media") throw unavailable();
  const target = new URL(r2.url + parseOps(uuid, id) + ".png");
  target.searchParams.set("X-Amz-Expires", "900");
  const signed = await r2.client.sign(target, {
    method: "PUT", headers: { "Content-Type": "image/png", "If-None-Match": "*" },
    aws: { signQuery: true, allHeaders: true },
  });
  return signed.url;
}

export async function checkStoredImage(id: string, expectedBytes?: number): Promise<void> {
  const objectId = parseOps(uuid, id);
  const r2 = configuredR2();
  if (!r2) {
    await readLocal(objectId);
    return;
  }
  const response = await requestR2(r2, objectId, { method: "HEAD" });
  await response.body?.cancel().catch(() => {});
  if (response.status === 404) throw missing();
  const length = Number(response.headers.get("content-length"));
  if (!response.ok || (expectedBytes !== undefined && length !== expectedBytes) || response.headers.get("content-type")?.toLowerCase() !== "image/png"
    || !Number.isInteger(length) || length <= pngMagic.length || length > maxBytes) {
    throw unavailable();
  }
}

export function assertObjectStoreConfigured(): void {
  configuredR2();
}

export const objects: ObjectStore = {
  async put(id, png) {
    const objectId = parseOps(uuid, id);
    if (png.byteLength > maxBytes) throw new OpsError(400, "图片必须是有效大小的 PNG");
    const bytes = Buffer.from(png);
    if (!validPng(bytes)) throw new OpsError(400, "图片必须是有效大小的 PNG");
    const r2 = configuredR2();
    if (r2) await writeR2(r2, objectId, bytes);
    else await writeLocal(objectId, bytes);
    return `/api/media/${objectId}`;
  },

  async get(id) {
    const objectId = parseOps(uuid, id);
    const r2 = configuredR2();
    return r2 ? readR2(r2, objectId) : readLocal(objectId);
  },

  async remove(id) {
    const objectId = parseOps(uuid, id);
    const r2 = configuredR2();
    if (r2) await removeR2(r2, objectId);
    else await rm(path.join(directory(), `${objectId}.png`), { force: true });
  },
};
