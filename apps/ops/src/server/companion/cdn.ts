import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import { OpsError } from "../db/validation";
import { sha256Hex } from "./schema";

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const MANIFEST_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

const R2_HOST_RE = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i;
const R2_BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

interface PublicR2Config {
  endpoint: string;
  bucket: string;
  client: AwsClient;
}

function readPublicR2Config(): PublicR2Config | null {
  const bucket = process.env.R2_IMAGE_BUCKET?.trim();
  const endpoint = process.env.R2_IMAGE_ENDPOINT?.trim().replace(/\/+$/, "");
  const accessKeyId = process.env.R2_IMAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_IMAGE_SECRET_ACCESS_KEY?.trim();

  if (!bucket && !endpoint && !accessKeyId && !secretAccessKey) {
    return null;
  }
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new OpsError(503, "公共 R2 CDN 凭据配置不完整（需同时设置 R2_IMAGE_BUCKET/ENDPOINT/ACCESS_KEY_ID/SECRET_ACCESS_KEY）");
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new OpsError(503, "R2_IMAGE_ENDPOINT 不是合法 URL");
  }
  if (parsed.protocol !== "https:" || !R2_HOST_RE.test(parsed.host) || !R2_BUCKET_RE.test(bucket)) {
    throw new OpsError(503, "R2_IMAGE_ENDPOINT 或 R2_IMAGE_BUCKET 格式非法");
  }
  return {
    endpoint,
    bucket,
    client: new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto", retries: 0 }),
  };
}

export function resolveStagingDir(): string {
  const custom = process.env.COMPANION_STAGING_DIR?.trim();
  if (custom) return path.resolve(custom);
  return path.resolve(process.env.OPS_DATA_DIR?.trim() || ".ops-data", "companion-staging");
}

export function resolveLocalCdnDir(): string | null {
  const explicit = process.env.COMPANION_CDN_LOCAL_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  if (!readPublicR2Config()) {
    return path.resolve(process.env.OPS_DATA_DIR?.trim() || ".ops-data", "companion-cdn");
  }
  return null;
}

async function writeAtomicFile(destination: string, body: Buffer): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true });
  const temp = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, body);
    await rename(temp, destination);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

function safeRelPath(root: string, key: string): string {
  const normalized = path.posix.normalize(key).replace(/^\/+/, "");
  if (!normalized || normalized.startsWith("..") || normalized.includes("\0")) {
    throw new OpsError(400, `非法对象键: ${key}`);
  }
  const target = path.resolve(root, normalized);
  if (!target.startsWith(path.resolve(root) + path.sep)) {
    throw new OpsError(400, `对象路径越界: ${key}`);
  }
  return target;
}

/** Private staging storage keeps unapproved candidate PNGs off the public CDN bucket. */
export async function writeStagedPackBinaries(
  packSha256: string,
  atlasPng: Buffer,
  fallbackPng: Buffer,
): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(packSha256)) throw new OpsError(400, "非法 packSha256");
  const root = resolveStagingDir();
  await Promise.all([
    writeAtomicFile(safeRelPath(root, `${packSha256}/atlas.png`), atlasPng),
    writeAtomicFile(safeRelPath(root, `${packSha256}/fallback.png`), fallbackPng),
  ]);
}

export async function readStagedPackBinaries(
  packSha256: string,
  expectedAtlasSha256: string,
  expectedFallbackSha256: string,
): Promise<{ atlasPng: Buffer; fallbackPng: Buffer }> {
  if (!/^[a-f0-9]{64}$/.test(packSha256)) throw new OpsError(400, "非法 packSha256");
  const root = resolveStagingDir();
  try {
    const [atlasPng, fallbackPng] = await Promise.all([
      readFile(safeRelPath(root, `${packSha256}/atlas.png`)),
      readFile(safeRelPath(root, `${packSha256}/fallback.png`)),
    ]);
    if (sha256Hex(atlasPng) !== expectedAtlasSha256 || sha256Hex(fallbackPng) !== expectedFallbackSha256) {
      throw new OpsError(409, "暂存素材 SHA-256 校验不匹配，已中止发布");
    }
    return { atlasPng, fallbackPng };
  } catch (error) {
    if (error instanceof OpsError) throw error;
    throw new OpsError(404, "未找到该版本的暂存 PNG 素材，请重新提交");
  }
}

async function putR2Object(
  r2: PublicR2Config,
  key: string,
  body: Buffer,
  contentType: string,
  immutable: boolean,
): Promise<void> {
  const checksum = sha256Hex(body);
  const target = `${r2.endpoint}/${r2.bucket}/${key.replace(/^\/+/, "")}`;
  const headers: Record<string, string> = {
    "content-type": contentType,
    "content-length": String(body.byteLength),
    "cache-control": immutable ? IMMUTABLE_CACHE_CONTROL : MANIFEST_CACHE_CONTROL,
    "x-amz-content-sha256": checksum,
    "x-amz-meta-sha256": checksum,
  };
  if (immutable) {
    headers["if-none-match"] = "*";
  }

  let response: Response;
  try {
    response = await r2.client.fetch(target, {
      method: "PUT",
      body: new Uint8Array(body),
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new OpsError(503, `R2 CDN 写入网络失败: ${key}`);
  }
  await response.body?.cancel().catch(() => {});

  if (response.ok) return;

  if (immutable && response.status === 412) {
    // Idempotent retry: confirm existing immutable object matches exact SHA-256.
    const head = await r2.client.fetch(target, {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    await head.body?.cancel().catch(() => {});
    if (head.ok && head.headers.get("x-amz-meta-sha256") === checksum) {
      return;
    }
    throw new OpsError(409, `R2 CDN 不可变对象冲突: ${key}`);
  }

  throw new OpsError(503, `R2 CDN 写入被拒绝 (HTTP ${response.status}): ${key}`);
}

export async function publishCdnObject(params: {
  key: string;
  body: Buffer;
  contentType: string;
  immutable: boolean;
}): Promise<{ target: "r2" | "local"; sha256: string }> {
  const { key, body, contentType, immutable } = params;
  const sha256 = sha256Hex(body);
  const r2 = readPublicR2Config();
  if (r2) {
    await putR2Object(r2, key, body, contentType, immutable);
    return { target: "r2", sha256 };
  }
  const localDir = resolveLocalCdnDir();
  if (!localDir) {
    throw new OpsError(503, "未配置公共 CDN 目标（R2_IMAGE_* 或 COMPANION_CDN_LOCAL_DIR）");
  }
  await writeAtomicFile(safeRelPath(localDir, key), body);
  return { target: "local", sha256 };
}

export async function verifyPublicReadback(relativeUrl: string, expectedSha256: string): Promise<void> {
  const origin = process.env.COMPANION_CDN_PUBLIC_ORIGIN?.trim().replace(/\/+$/, "");
  if (!origin) return;
  const url = `${origin}${relativeUrl.startsWith("/") ? relativeUrl : "/" + relativeUrl}`;
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new OpsError(502, `CDN 回读校验失败 (HTTP ${response.status}): ${relativeUrl}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256Hex(bytes) !== expectedSha256) {
    throw new OpsError(502, `CDN 回读 SHA-256 不一致: ${relativeUrl}`);
  }
}

export function describeCdnMode(): { mode: "r2" | "local"; targetLabel: string } {
  const r2 = readPublicR2Config();
  if (r2) return { mode: "r2", targetLabel: `r2://${r2.bucket}` };
  return { mode: "local", targetLabel: resolveLocalCdnDir() ?? ".ops-data/companion-cdn" };
}
