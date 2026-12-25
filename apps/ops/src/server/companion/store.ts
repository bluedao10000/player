import type { PoolClient } from "pg";
import { inTransaction, pool, requireDatabase } from "../db/postgres";
import { OpsError } from "../db/validation";
import {
  describeCdnMode,
  publishCdnObject,
  readStagedPackBinaries,
  verifyPublicReadback,
  writeStagedPackBinaries,
} from "./cdn";
import {
  buildImmutableCdnPaths,
  COMPANION_MANIFEST_PATH,
  COMPANION_MANIFEST_URL,
  COMPANION_SCHEMA_VERSION,
  publishCompanionActionSchema,
  reviewCompanionPackSchema,
  sha256Hex,
  validateAndDecodeStagedPack,
  type CompanionAtlas,
  type CompanionAuditAction,
  type CompanionBundleV1,
  type CompanionCharacterConfig,
  type CompanionManifestPackEntry,
  type CompanionManifestV1,
  type CompanionPackStatus,
} from "./schema";

export interface StoredCompanionPack {
  id: string;
  assetKey: string;
  workId: string;
  characterId: string;
  displayName: string;
  assetVersion: string;
  packSha256: string;
  atlasSha256: string;
  fallbackSha256: string;
  atlasBytes: number;
  fallbackBytes: number;
  frameCount: number;
  status: CompanionPackStatus;
  cdnPrefix: string;
  packUrl: string;
  atlasUrl: string;
  fallbackUrl: string;
  qcReport: Record<string, unknown> | null;
  createdBy: string;
  createdAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
}

export interface CompanionReleasePointer {
  assetKey: string;
  activeVersionId: string | null;
  previousVersionId: string | null;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
  lastReason: string;
}

export interface CompanionManifestState {
  globalEnabled: boolean;
  manifestVersion: number;
  manifestSha256: string | null;
  manifestUrl: string;
  updatedAt: string;
  updatedBy: string;
}

export interface CompanionAuditEntry {
  id: number;
  assetKey: string | null;
  versionId: string | null;
  action: CompanionAuditAction;
  actor: string;
  reason: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface CompanionCatalogSummary {
  cdn: { mode: "r2" | "local"; targetLabel: string };
  manifestState: CompanionManifestState;
  manifest: CompanionManifestV1;
  pointers: CompanionReleasePointer[];
  packs: StoredCompanionPack[];
  recentAudit: CompanionAuditEntry[];
}

interface PackRow {
  id: string;
  asset_key: string;
  work_id: string;
  character_id: string;
  display_name: string;
  asset_version: string;
  pack_sha256: string;
  atlas_sha256: string;
  fallback_sha256: string;
  atlas_bytes: number;
  fallback_bytes: number;
  frame_count: number;
  config: CompanionCharacterConfig;
  atlas: CompanionAtlas;
  qc_report: Record<string, unknown> | null;
  status: CompanionPackStatus;
  cdn_prefix: string;
  pack_url: string;
  atlas_url: string;
  fallback_url: string;
  created_by: string;
  created_at: Date;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  published_by: string | null;
  published_at: Date | null;
}

interface PointerRow {
  asset_key: string;
  active_version_id: string | null;
  previous_version_id: string | null;
  enabled: boolean;
  updated_at: Date;
  updated_by: string;
  last_reason: string;
}

interface ManifestStateRow {
  global_enabled: boolean;
  manifest_version: string | number;
  manifest_sha256: string | null;
  manifest_url: string;
  updated_at: Date;
  updated_by: string;
}

interface AuditRow {
  id: string | number;
  asset_key: string | null;
  version_id: string | null;
  action: CompanionAuditAction;
  actor: string;
  reason: string;
  details: Record<string, unknown>;
  created_at: Date;
}

function asIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function mapPackRow(row: PackRow): StoredCompanionPack {
  return {
    id: row.id,
    assetKey: row.asset_key,
    workId: row.work_id,
    characterId: row.character_id,
    displayName: row.display_name,
    assetVersion: row.asset_version,
    packSha256: row.pack_sha256,
    atlasSha256: row.atlas_sha256,
    fallbackSha256: row.fallback_sha256,
    atlasBytes: row.atlas_bytes,
    fallbackBytes: row.fallback_bytes,
    frameCount: row.frame_count,
    status: row.status,
    cdnPrefix: row.cdn_prefix,
    packUrl: row.pack_url,
    atlasUrl: row.atlas_url,
    fallbackUrl: row.fallback_url,
    qcReport: row.qc_report,
    createdBy: row.created_by,
    createdAt: asIso(row.created_at),
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at ? asIso(row.reviewed_at) : null,
    reviewNote: row.review_note,
    publishedBy: row.published_by,
    publishedAt: row.published_at ? asIso(row.published_at) : null,
  };
}

function mapPointerRow(row: PointerRow): CompanionReleasePointer {
  return {
    assetKey: row.asset_key,
    activeVersionId: row.active_version_id,
    previousVersionId: row.previous_version_id,
    enabled: row.enabled,
    updatedAt: asIso(row.updated_at),
    updatedBy: row.updated_by,
    lastReason: row.last_reason,
  };
}

function mapManifestStateRow(row: ManifestStateRow): CompanionManifestState {
  return {
    globalEnabled: row.global_enabled,
    manifestVersion: Number(row.manifest_version),
    manifestSha256: row.manifest_sha256,
    manifestUrl: row.manifest_url || COMPANION_MANIFEST_URL,
    updatedAt: asIso(row.updated_at),
    updatedBy: row.updated_by,
  };
}

function mapAuditRow(row: AuditRow): CompanionAuditEntry {
  return {
    id: Number(row.id),
    assetKey: row.asset_key,
    versionId: row.version_id,
    action: row.action,
    actor: row.actor,
    reason: row.reason,
    details: row.details ?? {},
    createdAt: asIso(row.created_at),
  };
}

async function buildManifestFromClient(client: Pick<PoolClient, "query">): Promise<{
  state: CompanionManifestState;
  manifest: CompanionManifestV1;
}> {
  const stateRes = await client.query<ManifestStateRow>(
    `SELECT global_enabled, manifest_version, manifest_sha256, manifest_url, updated_at, updated_by
     FROM companion.manifest_state
     WHERE id = true`,
  );
  const stateRow = stateRes.rows[0];
  if (!stateRow) throw new OpsError(503, "companion.manifest_state 未初始化，请先执行数据库迁移");
  const state = mapManifestStateRow(stateRow);

  const activeRes = await client.query<PackRow>(
    `SELECT pv.*
     FROM companion.release_pointers rp
     JOIN companion.pack_versions pv ON pv.id = rp.active_version_id
     WHERE rp.enabled = true
     ORDER BY rp.asset_key ASC`,
  );

  const packs: Record<string, CompanionManifestPackEntry> = {};
  for (const row of activeRes.rows) {
    packs[row.asset_key] = {
      workId: row.work_id,
      characterId: row.character_id,
      displayName: row.display_name,
      assetVersion: row.asset_version,
      packSha256: row.pack_sha256,
      packUrl: row.pack_url,
      atlasUrl: row.atlas_url,
      fallbackUrl: row.fallback_url,
      atlasSha256: row.atlas_sha256,
      fallbackSha256: row.fallback_sha256,
      atlasBytes: row.atlas_bytes,
      fallbackBytes: row.fallback_bytes,
      frameCount: row.frame_count,
      publishedAt: row.published_at ? asIso(row.published_at) : asIso(row.created_at),
    };
  }

  return {
    state,
    manifest: {
      schemaVersion: COMPANION_SCHEMA_VERSION,
      manifestVersion: state.manifestVersion,
      updatedAt: state.updatedAt,
      enabled: state.globalEnabled,
      packs,
    },
  };
}

async function writeManifestToCdn(
  client: PoolClient,
  actor: string,
): Promise<{ state: CompanionManifestState; manifest: CompanionManifestV1; cdnTarget: "r2" | "local" }> {
  const bumped = await client.query<ManifestStateRow>(
    `UPDATE companion.manifest_state
     SET manifest_version = manifest_version + 1,
         updated_at = now(),
         updated_by = $1
     WHERE id = true
     RETURNING global_enabled, manifest_version, manifest_sha256, manifest_url, updated_at, updated_by`,
    [actor],
  );
  const stateRow = bumped.rows[0];
  if (!stateRow) throw new OpsError(503, "companion.manifest_state 未初始化");

  const { manifest } = await buildManifestFromClient(client);
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const manifestSha256 = sha256Hex(manifestBytes);

  const result = await publishCdnObject({
    key: COMPANION_MANIFEST_PATH,
    body: manifestBytes,
    contentType: "application/json; charset=utf-8",
    immutable: false,
  });

  const saved = await client.query<ManifestStateRow>(
    `UPDATE companion.manifest_state
     SET manifest_sha256 = $1
     WHERE id = true
     RETURNING global_enabled, manifest_version, manifest_sha256, manifest_url, updated_at, updated_by`,
    [manifestSha256],
  );
  return {
    state: mapManifestStateRow(saved.rows[0]),
    manifest,
    cdnTarget: result.target,
  };
}

export async function stageCompanionPack(
  rawInput: unknown,
  actor = "operator",
): Promise<{ created: boolean; pack: StoredCompanionPack }> {
  requireDatabase();
  const decoded = await validateAndDecodeStagedPack(rawInput);
  const paths = buildImmutableCdnPaths(
    decoded.config.workId,
    decoded.config.characterId,
    decoded.config.assetVersion,
    decoded.packSha256,
  );

  // Store candidate binaries strictly in private staging (never public CDN before publish).
  await writeStagedPackBinaries(decoded.packSha256, decoded.atlasPng, decoded.fallbackPng);

  return inTransaction(async (client) => {
    const existing = await client.query<PackRow>(
      `SELECT * FROM companion.pack_versions WHERE pack_sha256 = $1`,
      [decoded.packSha256],
    );
    if (existing.rows[0]) {
      return { created: false, pack: mapPackRow(existing.rows[0]) };
    }

    const inserted = await client.query<PackRow>(
      `INSERT INTO companion.pack_versions (
         asset_key, work_id, character_id, display_name, asset_version,
         pack_sha256, atlas_sha256, fallback_sha256, atlas_bytes, fallback_bytes,
         frame_count, config, atlas, qc_report, status,
         cdn_prefix, pack_url, atlas_url, fallback_url, created_by
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9, $10,
         $11, $12::jsonb, $13::jsonb, $14::jsonb, 'staged',
         $15, $16, $17, $18, $19
       ) RETURNING *`,
      [
        decoded.assetKey,
        decoded.config.workId,
        decoded.config.characterId,
        decoded.config.displayName,
        decoded.config.assetVersion,
        decoded.packSha256,
        decoded.atlasSha256,
        decoded.fallbackSha256,
        decoded.atlasPng.byteLength,
        decoded.fallbackPng.byteLength,
        decoded.atlas.frames.length,
        JSON.stringify(decoded.config),
        JSON.stringify(decoded.atlas),
        decoded.qcReport ? JSON.stringify(decoded.qcReport) : null,
        paths.cdnPrefix,
        paths.packUrl,
        paths.atlasUrl,
        paths.fallbackUrl,
        actor,
      ],
    );
    const pack = mapPackRow(inserted.rows[0]);
    await client.query(
      `INSERT INTO companion.release_audit (asset_key, version_id, action, actor, reason, details)
       VALUES ($1, $2, 'stage', $3, $4, $5::jsonb)`,
      [
        pack.assetKey,
        pack.id,
        actor,
        `staged ${pack.assetVersion}`,
        JSON.stringify({ packSha256: pack.packSha256, frameCount: pack.frameCount, atlasBytes: pack.atlasBytes }),
      ],
    );
    return { created: true, pack };
  });
}

export async function reviewCompanionPack(
  rawInput: unknown,
  actor = "operator",
): Promise<StoredCompanionPack> {
  requireDatabase();
  const parsed = reviewCompanionPackSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new OpsError(400, "审核参数非法");
  }
  const { versionId, decision, note } = parsed.data;

  return inTransaction(async (client) => {
    const res = await client.query<PackRow>(
      `SELECT * FROM companion.pack_versions WHERE id = $1 FOR UPDATE`,
      [versionId],
    );
    const row = res.rows[0];
    if (!row) throw new OpsError(404, "未找到指定角色包版本");
    if (row.status === "published") {
      throw new OpsError(409, "已发布版本不可改回审核状态");
    }

    const updated = await client.query<PackRow>(
      `UPDATE companion.pack_versions
       SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4
       WHERE id = $1
       RETURNING *`,
      [versionId, decision, actor, note || null],
    );
    await client.query(
      `INSERT INTO companion.release_audit (asset_key, version_id, action, actor, reason, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        row.asset_key,
        row.id,
        decision === "approved" ? "approve" : "reject",
        actor,
        note || `marked ${decision}`,
        JSON.stringify({ previousStatus: row.status, nextStatus: decision }),
      ],
    );
    return mapPackRow(updated.rows[0]);
  });
}

export async function executeCompanionPublishAction(
  rawInput: unknown,
  actor = "operator",
): Promise<{
  action: string;
  cdnTarget: "r2" | "local";
  manifestState: CompanionManifestState;
  manifest: CompanionManifestV1;
  pack?: StoredCompanionPack;
  pointer?: CompanionReleasePointer;
}> {
  requireDatabase();
  const parsed = publishCompanionActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new OpsError(400, "发布操作参数非法");
  }
  const req = parsed.data;

  if (req.action === "publish") {
    // Step 1: Load and verify pack & staged PNGs before writing public CDN objects.
    const lookup = await pool.query<PackRow>(
      `SELECT * FROM companion.pack_versions WHERE id = $1`,
      [req.versionId],
    );
    const row = lookup.rows[0];
    if (!row) throw new OpsError(404, "未找到指定角色包版本");
    if (row.status !== "approved" && row.status !== "published") {
      throw new OpsError(409, `当前状态为 '${row.status}'，必须先审核通过 (approved) 才能发布到 CDN`);
    }

    const { atlasPng, fallbackPng } = await readStagedPackBinaries(
      row.pack_sha256,
      row.atlas_sha256,
      row.fallback_sha256,
    );
    const paths = buildImmutableCdnPaths(row.work_id, row.character_id, row.asset_version, row.pack_sha256);
    const bundle: CompanionBundleV1 = {
      schemaVersion: COMPANION_SCHEMA_VERSION,
      assetKey: row.asset_key,
      assetVersion: row.asset_version,
      packSha256: row.pack_sha256,
      atlasSha256: row.atlas_sha256,
      fallbackSha256: row.fallback_sha256,
      atlasUrl: paths.atlasUrl,
      fallbackUrl: paths.fallbackUrl,
      config: row.config,
      atlas: row.atlas,
    };
    const bundleBytes = Buffer.from(JSON.stringify(bundle, null, 2) + "\n", "utf8");
    const bundleSha256 = sha256Hex(bundleBytes);

    // Upload immutable pack artifacts first; if any fails, manifest is untouched.
    await Promise.all([
      publishCdnObject({ key: paths.atlasKey, body: atlasPng, contentType: "image/png", immutable: true }),
      publishCdnObject({ key: paths.fallbackKey, body: fallbackPng, contentType: "image/png", immutable: true }),
      publishCdnObject({ key: paths.packKey, body: bundleBytes, contentType: "application/json; charset=utf-8", immutable: true }),
    ]);

    await Promise.all([
      verifyPublicReadback(paths.atlasUrl, row.atlas_sha256),
      verifyPublicReadback(paths.fallbackUrl, row.fallback_sha256),
      verifyPublicReadback(paths.packUrl, bundleSha256),
    ]);

    const tx = await inTransaction(async (client) => {
      const updatedPack = await client.query<PackRow>(
        `UPDATE companion.pack_versions
         SET status = 'published', published_by = $2, published_at = COALESCE(published_at, now())
         WHERE id = $1
         RETURNING *`,
        [row.id, actor],
      );

      const curPtrRes = await client.query<PointerRow>(
        `SELECT * FROM companion.release_pointers WHERE asset_key = $1 FOR UPDATE`,
        [row.asset_key],
      );
      const curPtr = curPtrRes.rows[0];
      const nextPrevious = curPtr && curPtr.active_version_id && curPtr.active_version_id !== row.id
        ? curPtr.active_version_id
        : curPtr?.previous_version_id ?? null;

      const ptrRes = await client.query<PointerRow>(
        `INSERT INTO companion.release_pointers (
           asset_key, active_version_id, previous_version_id, enabled, updated_at, updated_by, last_reason
         ) VALUES ($1, $2, $3, true, now(), $4, $5)
         ON CONFLICT (asset_key) DO UPDATE SET
           previous_version_id = EXCLUDED.previous_version_id,
           active_version_id = EXCLUDED.active_version_id,
           enabled = true,
           updated_at = now(),
           updated_by = EXCLUDED.updated_by,
           last_reason = EXCLUDED.last_reason
         RETURNING *`,
        [row.asset_key, row.id, nextPrevious, actor, req.reason],
      );

      const publishedManifest = await writeManifestToCdn(client, actor);
      await client.query(
        `INSERT INTO companion.release_audit (asset_key, version_id, action, actor, reason, details)
         VALUES ($1, $2, 'publish', $3, $4, $5::jsonb)`,
        [
          row.asset_key,
          row.id,
          actor,
          req.reason,
          JSON.stringify({
            manifestVersion: publishedManifest.state.manifestVersion,
            packUrl: paths.packUrl,
            previousVersionId: nextPrevious,
          }),
        ],
      );

      return {
        action: "publish",
        cdnTarget: publishedManifest.cdnTarget,
        manifestState: publishedManifest.state,
        manifest: publishedManifest.manifest,
        pack: mapPackRow(updatedPack.rows[0]),
        pointer: mapPointerRow(ptrRes.rows[0]),
      };
    });

    if (tx.manifestState.manifestSha256) {
      await verifyPublicReadback(COMPANION_MANIFEST_URL, tx.manifestState.manifestSha256);
    }
    return tx;
  }

  if (req.action === "disable") {
    return inTransaction(async (client) => {
      const ptrRes = await client.query<PointerRow>(
        `UPDATE companion.release_pointers
         SET enabled = false, updated_at = now(), updated_by = $2, last_reason = $3
         WHERE asset_key = $1
         RETURNING *`,
        [req.assetKey, actor, req.reason],
      );
      if (!ptrRes.rows[0]) throw new OpsError(404, `未找到角色指针: ${req.assetKey}`);
      const publishedManifest = await writeManifestToCdn(client, actor);
      await client.query(
        `INSERT INTO companion.release_audit (asset_key, version_id, action, actor, reason, details)
         VALUES ($1, $2, 'disable', $3, $4, $5::jsonb)`,
        [
          req.assetKey,
          ptrRes.rows[0].active_version_id,
          actor,
          req.reason,
          JSON.stringify({ manifestVersion: publishedManifest.state.manifestVersion }),
        ],
      );
      return {
        action: "disable",
        cdnTarget: publishedManifest.cdnTarget,
        manifestState: publishedManifest.state,
        manifest: publishedManifest.manifest,
        pointer: mapPointerRow(ptrRes.rows[0]),
      };
    });
  }

  if (req.action === "rollback") {
    return inTransaction(async (client) => {
      const curRes = await client.query<PointerRow>(
        `SELECT * FROM companion.release_pointers WHERE asset_key = $1 FOR UPDATE`,
        [req.assetKey],
      );
      const cur = curRes.rows[0];
      if (!cur) throw new OpsError(404, `未找到角色指针: ${req.assetKey}`);

      const nextActive = cur.previous_version_id;
      const nextEnabled = Boolean(nextActive);
      const ptrRes = await client.query<PointerRow>(
        `UPDATE companion.release_pointers
         SET active_version_id = $2,
             previous_version_id = $3,
             enabled = $4,
             updated_at = now(),
             updated_by = $5,
             last_reason = $6
         WHERE asset_key = $1
         RETURNING *`,
        [req.assetKey, nextActive, cur.active_version_id, nextEnabled, actor, req.reason],
      );
      const publishedManifest = await writeManifestToCdn(client, actor);
      await client.query(
        `INSERT INTO companion.release_audit (asset_key, version_id, action, actor, reason, details)
         VALUES ($1, $2, 'rollback', $3, $4, $5::jsonb)`,
        [
          req.assetKey,
          nextActive,
          actor,
          req.reason,
          JSON.stringify({
            fromVersionId: cur.active_version_id,
            toVersionId: nextActive,
            enabled: nextEnabled,
            manifestVersion: publishedManifest.state.manifestVersion,
          }),
        ],
      );
      return {
        action: "rollback",
        cdnTarget: publishedManifest.cdnTarget,
        manifestState: publishedManifest.state,
        manifest: publishedManifest.manifest,
        pointer: mapPointerRow(ptrRes.rows[0]),
      };
    });
  }

  // toggle_global
  return inTransaction(async (client) => {
    await client.query(
      `UPDATE companion.manifest_state
       SET global_enabled = $1
       WHERE id = true`,
      [req.enabled],
    );
    const publishedManifest = await writeManifestToCdn(client, actor);
    await client.query(
      `INSERT INTO companion.release_audit (asset_key, version_id, action, actor, reason, details)
       VALUES (NULL, NULL, 'toggle_global', $1, $2, $3::jsonb)`,
      [
        actor,
        req.reason,
        JSON.stringify({ enabled: req.enabled, manifestVersion: publishedManifest.state.manifestVersion }),
      ],
    );
    return {
      action: "toggle_global",
      cdnTarget: publishedManifest.cdnTarget,
      manifestState: publishedManifest.state,
      manifest: publishedManifest.manifest,
    };
  });
}

export async function getCompanionCatalogSummary(limit = 100): Promise<CompanionCatalogSummary> {
  requireDatabase();
  const [manifestData, pointersRes, packsRes, auditRes] = await Promise.all([
    buildManifestFromClient(pool),
    pool.query<PointerRow>(`SELECT * FROM companion.release_pointers ORDER BY asset_key ASC`),
    pool.query<PackRow>(`SELECT * FROM companion.pack_versions ORDER BY created_at DESC LIMIT $1`, [limit]),
    pool.query<AuditRow>(`SELECT * FROM companion.release_audit ORDER BY created_at DESC, id DESC LIMIT 40`),
  ]);

  return {
    cdn: describeCdnMode(),
    manifestState: manifestData.state,
    manifest: manifestData.manifest,
    pointers: pointersRes.rows.map(mapPointerRow),
    packs: packsRes.rows.map(mapPackRow),
    recentAudit: auditRes.rows.map(mapAuditRow),
  };
}
