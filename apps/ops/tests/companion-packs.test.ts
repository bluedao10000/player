import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import sharp from "sharp";
import { isolateDemo } from "../scripts/demo-env";
import { startPostgres } from "../scripts/postgres";
import { editorEmailHeader } from "../src/server/access";
import {
  COMPANION_MANIFEST_PATH,
  executeCompanionPublishAction,
  getCompanionCatalogSummary,
  reviewCompanionPack,
  sha256Hex,
  stageCompanionPack,
  validateAndDecodeStagedPack,
} from "../src/server/companion";
import { GET as getPacksRoute, POST as postPacksRoute } from "../app/api/companion/packs/route";
import { POST as postReviewRoute } from "../app/api/companion/packs/review/route";
import { POST as postPublishRoute } from "../app/api/companion/packs/publish/route";

const MAOMAO_PACK_DIR = path.resolve(
  process.cwd(),
  "../web/src/features/worlds/companion/packs/apothecary-diaries-s3-2026/maomao",
);

let root: string;
let pg: Awaited<ReturnType<typeof startPostgres>>;
let pool: (typeof import("../src/server/db/postgres"))["pool"];
let migrate: (typeof import("../src/server/db/postgres"))["migrate"];

function loadRealMaomaoPayload(versionOverride?: string) {
  const config = JSON.parse(readFileSync(path.join(MAOMAO_PACK_DIR, "character.json"), "utf8"));
  if (versionOverride) config.assetVersion = versionOverride;
  const atlas = JSON.parse(readFileSync(path.join(MAOMAO_PACK_DIR, "atlas.json"), "utf8"));
  const atlasPng = readFileSync(path.join(MAOMAO_PACK_DIR, "atlas.png"));
  const fallbackPng = readFileSync(path.join(MAOMAO_PACK_DIR, "fallback.png"));
  return {
    config,
    atlas,
    atlasPngBase64: atlasPng.toString("base64"),
    fallbackPngBase64: fallbackPng.toString("base64"),
    qcReport: { verdict: "PASS", frameCount: 24 },
  };
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "folio-ops-companion-"));
  pg = await startPostgres(path.join(root, "pg"));
  isolateDemo(root, pg.url);
  process.env.COMPANION_STAGING_DIR = path.join(root, "staging");
  process.env.COMPANION_CDN_LOCAL_DIR = path.join(root, "cdn");
  delete process.env.R2_IMAGE_BUCKET;
  delete process.env.R2_IMAGE_ENDPOINT;
  delete process.env.R2_IMAGE_ACCESS_KEY_ID;
  delete process.env.R2_IMAGE_SECRET_ACCESS_KEY;
  delete process.env.COMPANION_CDN_PUBLIC_ORIGIN;

  const dbMod = await import("../src/server/db/postgres");
  pool = dbMod.pool;
  migrate = dbMod.migrate;
  await migrate();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE companion.release_audit, companion.release_pointers, companion.pack_versions RESTART IDENTITY CASCADE`,
  );
  await pool.query(
    `UPDATE companion.manifest_state
     SET global_enabled = false, manifest_version = 0, manifest_sha256 = NULL, updated_by = 'system'
     WHERE id = true`,
  );
  await rm(path.join(root, "staging"), { recursive: true, force: true });
  await rm(path.join(root, "cdn"), { recursive: true, force: true });
});

after(async () => {
  if (pool) await pool.end();
  if (pg) await pg.stop();
  if (root) await rm(root, { recursive: true, force: true });
});

test("validateAndDecodeStagedPack rejects opaque PNG lacking transparent background", async () => {
  const payload = loadRealMaomaoPayload();
  const opaquePng = await sharp({
    create: { width: 2048, height: 768, channels: 4, background: { r: 255, g: 0, b: 255, alpha: 1 } },
  })
    .png()
    .toBuffer();
  payload.atlasPngBase64 = opaquePng.toString("base64");

  await assert.rejects(
    () => validateAndDecodeStagedPack(payload),
    /缺少透明背景/,
  );
});

test("stage -> approve -> publish -> global toggle -> v2 -> rollback -> disable lifecycle", async () => {
  const cdnDir = path.join(root, "cdn");
  const stagingDir = path.join(root, "staging");

  // 1. Stage v1: binaries stay strictly in private staging, NOT on public CDN.
  const v1Payload = loadRealMaomaoPayload("2026.12.25-v1");
  const staged1 = await stageCompanionPack(v1Payload, "qa@example.org");
  assert.equal(staged1.created, true);
  assert.equal(staged1.pack.status, "staged");
  assert.equal(staged1.pack.assetKey, "apothecary-diaries-s3-2026/maomao");
  assert.ok(existsSync(path.join(stagingDir, staged1.pack.packSha256, "atlas.png")));
  assert.equal(existsSync(path.join(cdnDir, COMPANION_MANIFEST_PATH)), false);
  assert.equal(existsSync(path.join(cdnDir, staged1.pack.cdnPrefix, "atlas.png")), false);

  // Duplicate stage is idempotent.
  const dup = await stageCompanionPack(v1Payload, "qa@example.org");
  assert.equal(dup.created, false);
  assert.equal(dup.pack.id, staged1.pack.id);

  // 2. Unapproved pack cannot be published to CDN.
  await assert.rejects(
    () => executeCompanionPublishAction({ action: "publish", versionId: staged1.pack.id }, "ops@example.org"),
    /必须先审核通过/,
  );

  // 3. Approve then publish v1 to CDN.
  const approved1 = await reviewCompanionPack(
    { versionId: staged1.pack.id, decision: "approved", note: "frames checked" },
    "reviewer@example.org",
  );
  assert.equal(approved1.status, "approved");

  const pub1 = await executeCompanionPublishAction(
    { action: "publish", versionId: staged1.pack.id, reason: "initial canary" },
    "ops@example.org",
  );
  assert.equal(pub1.cdnTarget, "local");
  assert.equal(pub1.manifestState.manifestVersion, 1);
  assert.equal(pub1.manifest.enabled, false);
  assert.ok(pub1.manifest.packs["apothecary-diaries-s3-2026/maomao"]);

  // Verify immutable CDN artifacts and exact SHA-256.
  const publishedAtlasPath = path.join(cdnDir, staged1.pack.cdnPrefix, "atlas.png");
  const publishedFallbackPath = path.join(cdnDir, staged1.pack.cdnPrefix, "fallback.png");
  const publishedBundlePath = path.join(cdnDir, staged1.pack.cdnPrefix, "pack.json");
  const manifestPath = path.join(cdnDir, COMPANION_MANIFEST_PATH);
  assert.ok(existsSync(publishedAtlasPath));
  assert.ok(existsSync(publishedFallbackPath));
  assert.ok(existsSync(publishedBundlePath));
  assert.ok(existsSync(manifestPath));
  assert.equal(sha256Hex(readFileSync(publishedAtlasPath)), staged1.pack.atlasSha256);
  assert.equal(sha256Hex(readFileSync(publishedFallbackPath)), staged1.pack.fallbackSha256);

  const bundle = JSON.parse(readFileSync(publishedBundlePath, "utf8"));
  assert.equal(bundle.assetKey, "apothecary-diaries-s3-2026/maomao");
  assert.equal(bundle.atlasUrl, staged1.pack.atlasUrl);

  // 4. Global toggle flips live manifest enabled flag immediately.
  const toggledOn = await executeCompanionPublishAction(
    { action: "toggle_global", enabled: true, reason: "open rollout" },
    "ops@example.org",
  );
  assert.equal(toggledOn.manifest.enabled, true);
  assert.equal(JSON.parse(readFileSync(manifestPath, "utf8")).enabled, true);

  // 5. Publish v2, then rollback to v1 cleanly.
  const staged2 = await stageCompanionPack(loadRealMaomaoPayload("2026.12.26-v2"), "qa@example.org");
  await reviewCompanionPack({ versionId: staged2.pack.id, decision: "approved", note: "v2 ok" }, "reviewer@example.org");
  const pub2 = await executeCompanionPublishAction(
    { action: "publish", versionId: staged2.pack.id, reason: "upgrade to v2" },
    "ops@example.org",
  );
  assert.equal(pub2.manifest.packs["apothecary-diaries-s3-2026/maomao"].assetVersion, "2026.12.26-v2");
  assert.equal(pub2.pointer?.previousVersionId, staged1.pack.id);

  const rolled = await executeCompanionPublishAction(
    { action: "rollback", assetKey: "apothecary-diaries-s3-2026/maomao", reason: "revert to v1" },
    "ops@example.org",
  );
  assert.equal(rolled.manifest.packs["apothecary-diaries-s3-2026/maomao"].assetVersion, "2026.12.25-v1");
  // Previous v2 immutable file remains on CDN for in-flight browser tabs.
  assert.ok(existsSync(path.join(cdnDir, staged2.pack.cdnPrefix, "pack.json")));

  // 6. Disable removes character from manifest without deleting immutable files.
  const disabled = await executeCompanionPublishAction(
    { action: "disable", assetKey: "apothecary-diaries-s3-2026/maomao", reason: "pause maomao" },
    "ops@example.org",
  );
  assert.equal(disabled.manifest.packs["apothecary-diaries-s3-2026/maomao"], undefined);
  assert.ok(existsSync(publishedAtlasPath));

  const summary = await getCompanionCatalogSummary();
  assert.equal(summary.packs.length, 2);
  assert.ok(summary.recentAudit.length >= 6);
});

test("HTTP API route handlers support stage, review, publish, and summary", async () => {
  const payload = loadRealMaomaoPayload("2026.12.26-http");
  const stageRes = await postPacksRoute(
    new Request("http://127.0.0.1:3000/api/companion/packs", {
      method: "POST",
      headers: { "content-type": "application/json", [editorEmailHeader]: "api-editor@example.org" },
      body: JSON.stringify(payload),
    }),
  );
  assert.equal(stageRes.status, 201);
  const staged = await stageRes.json();
  assert.equal(staged.pack.status, "staged");

  const revRes = await postReviewRoute(
    new Request("http://127.0.0.1:3000/api/companion/packs/review", {
      method: "POST",
      headers: { "content-type": "application/json", [editorEmailHeader]: "api-reviewer@example.org" },
      body: JSON.stringify({ versionId: staged.pack.id, decision: "approved", note: "ok" }),
    }),
  );
  assert.equal(revRes.status, 200);

  const pubRes = await postPublishRoute(
    new Request("http://127.0.0.1:3000/api/companion/packs/publish", {
      method: "POST",
      headers: { "content-type": "application/json", [editorEmailHeader]: "api-ops@example.org" },
      body: JSON.stringify({ action: "publish", versionId: staged.pack.id, reason: "http test" }),
    }),
  );
  assert.equal(pubRes.status, 200);

  const listRes = await getPacksRoute(new Request("http://127.0.0.1:3000/api/companion/packs"));
  assert.equal(listRes.status, 200);
  const summary = await listRes.json();
  assert.equal(summary.packs.length, 1);
  assert.ok(summary.manifest.packs["apothecary-diaries-s3-2026/maomao"]);
});
