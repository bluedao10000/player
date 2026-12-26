import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { OpsError } from "../db/validation";

export const COMPANION_SCHEMA_VERSION = 1;
export const COMPANION_MANIFEST_PATH = "published/v1/companions/manifest.json";
export const COMPANION_MANIFEST_URL = "/" + COMPANION_MANIFEST_PATH;

const MAX_ATLAS_PNG_BYTES = 8 * 1024 * 1024;
const MAX_FALLBACK_PNG_BYTES = 2 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export const companionSlugSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "invalid slug");

export const companionAssetVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, "invalid assetVersion");

export const companionAssetKeySchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/, "invalid assetKey");

export const companionPackStatuses = [
  "staged",
  "approved",
  "published",
  "rejected",
  "archived",
] as const;
export type CompanionPackStatus = (typeof companionPackStatuses)[number];

export const companionAuditActions = [
  "stage",
  "approve",
  "reject",
  "publish",
  "disable",
  "rollback",
  "toggle_global",
] as const;
export type CompanionAuditAction = (typeof companionAuditActions)[number];

const REQUIRED_MOODS = ["calm", "warm", "flustered", "sharp", "guarded", "wavering"] as const;

const rectSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});

const asepriteFrameSchema = z.object({
  filename: z.string().min(1),
  frame: rectSchema,
  rotated: z.boolean().optional().default(false),
  trimmed: z.boolean().optional().default(false),
  spriteSourceSize: rectSchema.optional(),
  sourceSize: z.object({ w: z.number().int().positive(), h: z.number().int().positive() }).optional(),
  duration: z.number().int().positive(),
});

const asepriteTagSchema = z.object({
  name: z.string().min(1).max(64),
  from: z.number().int().min(0),
  to: z.number().int().min(0),
  direction: z.enum(["forward", "reverse", "pingpong"]),
});

export const companionAtlasSchema = z.object({
  frames: z.array(asepriteFrameSchema).min(1).max(256),
  meta: z.object({
    app: z.string().optional(),
    version: z.string().optional(),
    image: z.string().optional(),
    format: z.string().optional(),
    size: z.object({
      w: z.number().int().positive().max(8192),
      h: z.number().int().positive().max(8192),
    }),
    scale: z.string().optional(),
    frameTags: z.array(asepriteTagSchema).min(1).max(64),
  }),
});

const actionConfigSchema = z.object({
  tag: z.string().min(1).max(64),
  loop: z.boolean(),
  then: z.string().min(1).max(64).optional(),
  holdLastMs: z.number().int().min(0).max(10_000).optional(),
  frameDurationsMs: z.array(z.number().int().positive().max(10_000)).min(1).max(128),
  blinkFrameIndex: z.number().int().min(0).optional(),
  organicBlinkMinMs: z.number().int().positive().optional(),
  organicBlinkMaxMs: z.number().int().positive().optional(),
  travelBodyWidths: z.number().min(0).max(10),
  stridePhaseWeights: z.array(z.number().min(0)).optional(),
  travelPhaseWeights: z.array(z.number().min(0)).optional(),
  anchorOffsets: z.array(z.tuple([z.number(), z.number()])).optional(),
});

const moodConfigSchema = z.object({
  label: z.string().max(64),
  defaultIntent: z.enum([
    "enter_stage",
    "idle_rest",
    "quiet_companion",
    "curious_step",
    "bashful_react",
    "playful_tumble",
    "tap_react",
  ]),
  hasDedicatedFrames: z.boolean(),
  note: z.string().max(240).optional(),
});

export const companionCharacterConfigSchema = z.object({
  schemaVersion: z.literal(COMPANION_SCHEMA_VERSION),
  workId: companionSlugSchema,
  workTitle: z.string().min(1).max(160),
  characterId: companionSlugSchema,
  displayName: z.string().min(1).max(120),
  subtitle: z.string().max(160).optional(),
  assetVersion: companionAssetVersionSchema,
  baseFacing: z.enum(["right", "left"]),
  defaultAction: z.string().min(1).max(64),
  display: z.object({
    targetHeightPx: z.number().positive(),
    minHeightPx: z.number().positive(),
    maxHeightPx: z.number().positive(),
    narrowCompactAvatarPx: z.number().positive(),
    footPadPx: z.number().min(0),
    frameHeightPx: z.number().positive(),
    frameWidthPx: z.number().positive().optional(),
    standingHeightPx: z.number().positive().optional(),
  }),
  actions: z.record(z.string(), actionConfigSchema),
  intentMap: z.record(z.string(), z.object({
    action: z.string().min(1).max(64),
    fallbackAction: z.string().min(1).max(64),
    suppressRandomIdle: z.boolean().optional(),
    stepDistanceBodyWidths: z.number().min(0).max(10).optional(),
    description: z.string().max(240).optional(),
  })),
  moodMap: z.record(z.string(), moodConfigSchema),
  fallback: z.object({
    unknownAction: z.string().min(1).max(64),
    missingAssetMode: z.string().min(1).max(64),
  }),
});

export type CompanionCharacterConfig = z.infer<typeof companionCharacterConfigSchema>;
export type CompanionAtlas = z.infer<typeof companionAtlasSchema>;

export const stageCompanionPackSchema = z.object({
  config: companionCharacterConfigSchema,
  atlas: companionAtlasSchema,
  atlasPngBase64: z.string().min(32),
  fallbackPngBase64: z.string().min(32),
  qcReport: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const reviewCompanionPackSchema = z.object({
  versionId: z.uuid(),
  decision: z.enum(["approved", "rejected"]),
  note: z.string().max(500).optional().default(""),
});

export const publishCompanionActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("publish"),
    versionId: z.uuid(),
    reason: z.string().min(1).max(300).optional().default("operator publish"),
  }),
  z.object({
    action: z.literal("disable"),
    assetKey: companionAssetKeySchema,
    reason: z.string().min(1).max(300).optional().default("operator disable"),
  }),
  z.object({
    action: z.literal("rollback"),
    assetKey: companionAssetKeySchema,
    reason: z.string().min(1).max(300).optional().default("operator rollback"),
  }),
  z.object({
    action: z.literal("toggle_global"),
    enabled: z.boolean(),
    reason: z.string().min(1).max(300).optional().default("operator toggle global"),
  }),
]);

export interface CompanionManifestPackEntry {
  workId: string;
  characterId: string;
  displayName: string;
  assetVersion: string;
  packSha256: string;
  packUrl: string;
  atlasUrl: string;
  fallbackUrl: string;
  atlasSha256: string;
  fallbackSha256: string;
  atlasBytes: number;
  fallbackBytes: number;
  frameCount: number;
  publishedAt: string;
}

export interface CompanionManifestV1 {
  schemaVersion: 1;
  manifestVersion: number;
  updatedAt: string;
  enabled: boolean;
  packs: Record<string, CompanionManifestPackEntry>;
}

export interface CompanionBundleV1 {
  schemaVersion: 1;
  assetKey: string;
  assetVersion: string;
  packSha256: string;
  atlasSha256: string;
  fallbackSha256: string;
  atlasUrl: string;
  fallbackUrl: string;
  config: CompanionCharacterConfig;
  atlas: CompanionAtlas;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonicalJson(v)).join(",") + "}";
}

export function computePackSha256(
  config: CompanionCharacterConfig,
  atlas: CompanionAtlas,
  atlasSha256: string,
  fallbackSha256: string,
): string {
  return sha256Hex(canonicalJson({
    schemaVersion: COMPANION_SCHEMA_VERSION,
    config,
    atlas,
    atlasSha256,
    fallbackSha256,
  }));
}

export function buildImmutableCdnPaths(
  workId: string,
  characterId: string,
  assetVersion: string,
  packSha256: string,
) {
  const shortHash = packSha256.slice(0, 12);
  const cdnPrefix = `published/v1/companions/packs/${workId}/${characterId}/${assetVersion}-${shortHash}`;
  return {
    cdnPrefix,
    packKey: `${cdnPrefix}/pack.json`,
    atlasKey: `${cdnPrefix}/atlas.png`,
    fallbackKey: `${cdnPrefix}/fallback.png`,
    packUrl: `/${cdnPrefix}/pack.json`,
    atlasUrl: `/${cdnPrefix}/atlas.png`,
    fallbackUrl: `/${cdnPrefix}/fallback.png`,
  };
}

function decodeBase64Png(raw: string, maxBytes: number, label: string): Buffer {
  const cleaned = raw.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new OpsError(400, `${label} 不是合法的 Base64 编码`);
  }
  const bytes = Buffer.from(cleaned, "base64");
  if (bytes.byteLength < PNG_MAGIC.byteLength + 16 || bytes.byteLength > maxBytes) {
    throw new OpsError(400, `${label} 大小超限或为空`);
  }
  if (!bytes.subarray(0, PNG_MAGIC.byteLength).equals(PNG_MAGIC)) {
    throw new OpsError(400, `${label} 必须为 PNG 文件`);
  }
  return bytes;
}

export async function validateAndDecodeStagedPack(rawInput: unknown): Promise<{
  config: CompanionCharacterConfig;
  atlas: CompanionAtlas;
  atlasPng: Buffer;
  fallbackPng: Buffer;
  atlasSha256: string;
  fallbackSha256: string;
  packSha256: string;
  assetKey: string;
  qcReport: Record<string, unknown> | null;
}> {
  const parsed = stageCompanionPackSchema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new OpsError(400, `角色包结构校验失败: ${first?.path.join(".") || "root"} ${first?.message || ""}`);
  }

  const { config, atlas, atlasPngBase64, fallbackPngBase64, qcReport } = parsed.data;
  const assetKey = `${config.workId}/${config.characterId}`;

  // Cross-validate actions, defaultAction, moods, and atlas frameTags.
  if (!config.actions[config.defaultAction]) {
    throw new OpsError(400, `defaultAction '${config.defaultAction}' 未在 actions 中定义`);
  }
  for (const mood of REQUIRED_MOODS) {
    if (!config.moodMap[mood]) {
      throw new OpsError(400, `moodMap 缺少必需情绪 '${mood}'`);
    }
  }

  const tagMap = new Map<string, (typeof atlas.meta.frameTags)[number]>();
  for (const tag of atlas.meta.frameTags) {
    if (tag.to < tag.from || tag.to >= atlas.frames.length) {
      throw new OpsError(400, `atlas frameTag '${tag.name}' 帧索引越界 (${tag.from}-${tag.to})`);
    }
    tagMap.set(tag.name, tag);
  }
  if (!tagMap.has(config.defaultAction)) {
    throw new OpsError(400, `atlas.json 缺少 defaultAction '${config.defaultAction}' 对应的 frameTag`);
  }
  for (const [actName, actCfg] of Object.entries(config.actions)) {
    const tag = tagMap.get(actCfg.tag);
    if (!tag) throw new OpsError(400, `动作 '${actName}' 引用的 tag '${actCfg.tag}' 不存在`);
    const tagCount = tag.to - tag.from + 1;
    if (actCfg.frameDurationsMs.length !== tagCount) {
      throw new OpsError(400, `动作 '${actName}' frameDurationsMs 长度与帧数不匹配`);
    }
    if (actCfg.anchorOffsets && actCfg.anchorOffsets.length !== tagCount) {
      throw new OpsError(400, `动作 '${actName}' anchorOffsets 长度与帧数不匹配`);
    }
  }

  const atlasPng = decodeBase64Png(atlasPngBase64, MAX_ATLAS_PNG_BYTES, "atlas.png");
  const fallbackPng = decodeBase64Png(fallbackPngBase64, MAX_FALLBACK_PNG_BYTES, "fallback.png");

  // Decode PNG headers and verify 8-bit RGBA transparency + non-empty content per frame.
  const atlasImg = sharp(atlasPng, { limitInputPixels: 32_000_000 });
  const atlasMeta = await atlasImg.metadata();
  if (atlasMeta.format !== "png" || atlasMeta.channels !== 4 || !atlasMeta.hasAlpha) {
    throw new OpsError(400, "atlas.png 必须为带透明通道的 8-bit RGBA PNG");
  }
  if (atlasMeta.width !== atlas.meta.size.w || atlasMeta.height !== atlas.meta.size.h) {
    throw new OpsError(
      400,
      `atlas.png 实际尺寸 (${atlasMeta.width}x${atlasMeta.height}) 与 atlas.json (${atlas.meta.size.w}x${atlas.meta.size.h}) 不一致`,
    );
  }

  const { data: rgba, info } = await atlasImg.raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < atlas.frames.length; i++) {
    const f = atlas.frames[i].frame;
    if (f.x + f.w > info.width || f.y + f.h > info.height) {
      throw new OpsError(400, `帧 #${i} 矩形超出图集边界`);
    }
    let aMin = 255;
    let aMax = 0;
    let solid = 0;
    for (let py = 0; py < f.h; py++) {
      const rowOffset = (f.y + py) * info.width * 4;
      for (let px = 0; px < f.w; px++) {
        const a = rgba[rowOffset + (f.x + px) * 4 + 3];
        if (a < aMin) aMin = a;
        if (a > aMax) aMax = a;
        if (a >= 16) solid++;
      }
    }
    if (aMin !== 0) throw new OpsError(400, `帧 #${i} 缺少透明背景 (alphaMin=${aMin})`);
    if (aMax < 200) throw new OpsError(400, `帧 #${i} 缺少有效不透明主体 (alphaMax=${aMax})`);
    if (solid < 64) throw new OpsError(400, `帧 #${i} 内容过少 (solidPixels=${solid})`);
  }

  const fbMeta = await sharp(fallbackPng, { limitInputPixels: 8_000_000 }).metadata();
  if (fbMeta.format !== "png" || fbMeta.channels !== 4 || !fbMeta.hasAlpha || !fbMeta.width || !fbMeta.height) {
    throw new OpsError(400, "fallback.png 必须为带透明通道的 RGBA PNG");
  }

  const atlasSha256 = sha256Hex(atlasPng);
  const fallbackSha256 = sha256Hex(fallbackPng);
  const packSha256 = computePackSha256(config, atlas, atlasSha256, fallbackSha256);

  return {
    config,
    atlas,
    atlasPng,
    fallbackPng,
    atlasSha256,
    fallbackSha256,
    packSha256,
    assetKey,
    qcReport: qcReport ?? null,
  };
}
