#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

for (const filename of [".env.local", ".env"]) {
  if (existsSync(filename)) process.loadEnvFile(filename);
}

const {
  buildImmutableCdnPaths,
  COMPANION_MANIFEST_PATH,
  COMPANION_SCHEMA_VERSION,
  describeCdnMode,
  executeCompanionPublishAction,
  getCompanionCatalogSummary,
  publishCdnObject,
  reviewCompanionPack,
  stageCompanionPack,
  validateAndDecodeStagedPack,
} = await import("../src/server/companion");
const { migrate, pool } = await import("../src/server/db/postgres");

interface CliArgs {
  packDirs: string[];
  distRoot?: string;
  approve: boolean;
  publish: boolean;
  enableGlobal: boolean;
  disableGlobal: boolean;
  disableKey?: string;
  rollbackKey?: string;
  status: boolean;
  directCdn: boolean;
  actor: string;
  reason: string;
}

function resolveCliPath(raw: string): string {
  if (path.isAbsolute(raw)) return raw;
  const base = process.env.INIT_CWD || process.cwd();
  const fromInit = path.resolve(base, raw);
  if (existsSync(fromInit)) return fromInit;
  return path.resolve(process.cwd(), raw);
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    packDirs: [],
    approve: false,
    publish: false,
    enableGlobal: false,
    disableGlobal: false,
    status: false,
    directCdn: false,
    actor: process.env.OPS_BASIC_EDITOR_EMAIL?.trim() || "ops-cli",
    reason: "cli companion publish",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--pack-dir" && argv[i + 1]) out.packDirs.push(resolveCliPath(argv[++i]));
    else if (arg === "--dist-root" && argv[i + 1]) out.distRoot = resolveCliPath(argv[++i]);
    else if (arg === "--approve") out.approve = true;
    else if (arg === "--publish") out.publish = true;
    else if (arg === "--enable-global") out.enableGlobal = true;
    else if (arg === "--disable-global") out.disableGlobal = true;
    else if (arg === "--disable" && argv[i + 1]) out.disableKey = argv[++i];
    else if (arg === "--rollback" && argv[i + 1]) out.rollbackKey = argv[++i];
    else if (arg === "--status") out.status = true;
    else if (arg === "--direct-cdn") out.directCdn = true;
    else if (arg === "--actor" && argv[i + 1]) out.actor = argv[++i];
    else if (arg === "--reason" && argv[i + 1]) out.reason = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: companion-publish.ts [options]
  --pack-dir <dir>     Validated pack dir containing character.json, atlas.json, atlas.png, fallback.png
  --dist-root <dir>    Batch dist root (<dist-root>/<work>/<char>)
  --approve            Approve staged pack(s)
  --publish            Publish approved pack(s) to CDN + update manifest.json
  --enable-global      Set manifest global enabled=true
  --disable-global     Set manifest global enabled=false
  --disable <key>      Disable a single character key in manifest
  --rollback <key>     Roll back a character pointer to previous version
  --direct-cdn         Validate and publish directly to configured CDN (R2 or COMPANION_CDN_LOCAL_DIR) without Postgres
  --status             Print current Ops companion catalog summary`);
      process.exit(0);
    }
  }
  return out;
}

async function discoverPackDirs(args: CliArgs): Promise<string[]> {
  const dirs = [...args.packDirs];
  if (args.distRoot && existsSync(args.distRoot)) {
    for (const workEntry of await readdir(args.distRoot, { withFileTypes: true })) {
      if (!workEntry.isDirectory()) continue;
      const workPath = path.join(args.distRoot, workEntry.name);
      for (const charEntry of await readdir(workPath, { withFileTypes: true })) {
        if (!charEntry.isDirectory()) continue;
        const candidate = path.join(workPath, charEntry.name);
        if (existsSync(path.join(candidate, "character.json"))) {
          dirs.push(candidate);
        }
      }
    }
  }
  return dirs;
}

async function loadPackPayload(dir: string) {
  const [cfgRaw, atlasRaw, atlasPng, fallbackPng] = await Promise.all([
    readFile(path.join(dir, "character.json"), "utf8"),
    readFile(path.join(dir, "atlas.json"), "utf8"),
    readFile(path.join(dir, "atlas.png")),
    readFile(path.join(dir, "fallback.png")),
  ]);
  return {
    config: JSON.parse(cfgRaw),
    atlas: JSON.parse(atlasRaw),
    atlasPngBase64: atlasPng.toString("base64"),
    fallbackPngBase64: fallbackPng.toString("base64"),
  };
}

async function runDirectCdn(args: CliArgs, dirs: string[]) {
  if (dirs.length === 0) throw new Error("Provide at least one --pack-dir or --dist-root for --direct-cdn");
  const now = new Date().toISOString();
  const packs: Record<string, unknown> = {};
  for (const dir of dirs) {
    const payload = await loadPackPayload(dir);
    const decoded = await validateAndDecodeStagedPack(payload);
    const paths = buildImmutableCdnPaths(
      decoded.config.workId,
      decoded.config.characterId,
      decoded.config.assetVersion,
      decoded.packSha256,
    );
    const bundle = {
      schemaVersion: COMPANION_SCHEMA_VERSION,
      assetKey: decoded.assetKey,
      assetVersion: decoded.config.assetVersion,
      packSha256: decoded.packSha256,
      atlasSha256: decoded.atlasSha256,
      fallbackSha256: decoded.fallbackSha256,
      atlasUrl: paths.atlasUrl,
      fallbackUrl: paths.fallbackUrl,
      config: decoded.config,
      atlas: decoded.atlas,
    };
    const bundleBytes = Buffer.from(JSON.stringify(bundle, null, 2) + "\n", "utf8");
    await Promise.all([
      publishCdnObject({ key: paths.atlasKey, body: decoded.atlasPng, contentType: "image/png", immutable: true }),
      publishCdnObject({ key: paths.fallbackKey, body: decoded.fallbackPng, contentType: "image/png", immutable: true }),
      publishCdnObject({ key: paths.packKey, body: bundleBytes, contentType: "application/json; charset=utf-8", immutable: true }),
    ]);
    packs[decoded.assetKey] = {
      workId: decoded.config.workId,
      characterId: decoded.config.characterId,
      displayName: decoded.config.displayName,
      assetVersion: decoded.config.assetVersion,
      packSha256: decoded.packSha256,
      packUrl: paths.packUrl,
      atlasUrl: paths.atlasUrl,
      fallbackUrl: paths.fallbackUrl,
      atlasSha256: decoded.atlasSha256,
      fallbackSha256: decoded.fallbackSha256,
      atlasBytes: decoded.atlasPng.byteLength,
      fallbackBytes: decoded.fallbackPng.byteLength,
      frameCount: decoded.atlas.frames.length,
      publishedAt: now,
    };
    console.info(`[companion:publish] direct-cdn uploaded ${decoded.assetKey}@${decoded.config.assetVersion} -> ${paths.packUrl}`);
  }
  const manifest = {
    schemaVersion: COMPANION_SCHEMA_VERSION,
    manifestVersion: Math.floor(Date.now() / 1000),
    updatedAt: now,
    enabled: !args.disableGlobal,
    packs,
  };
  await publishCdnObject({
    key: COMPANION_MANIFEST_PATH,
    body: Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"),
    contentType: "application/json; charset=utf-8",
    immutable: false,
  });
  console.info(`[companion:publish] direct-cdn manifest published (${Object.keys(packs).length} packs, target=${describeCdnMode().targetLabel})`);
}

const args = parseArgs(process.argv.slice(2));
const dirs = await discoverPackDirs(args);

if (args.directCdn) {
  await runDirectCdn(args, dirs);
  process.exit(0);
}

try {
  await migrate();
  for (const dir of dirs) {
    const payload = await loadPackPayload(dir);
    const staged = await stageCompanionPack(payload, args.actor);
    console.info(`[companion:publish] staged ${staged.pack.assetKey}@${staged.pack.assetVersion} (id=${staged.pack.id}, created=${staged.created})`);
    if (args.approve || args.publish) {
      if (staged.pack.status === "staged") {
        await reviewCompanionPack({ versionId: staged.pack.id, decision: "approved", note: args.reason }, args.actor);
        console.info(`[companion:publish] approved ${staged.pack.assetKey}`);
      }
    }
    if (args.publish) {
      const pub = await executeCompanionPublishAction(
        { action: "publish", versionId: staged.pack.id, reason: args.reason },
        args.actor,
      );
      console.info(
        `[companion:publish] published ${staged.pack.assetKey} -> manifest v${pub.manifestState.manifestVersion} (${pub.cdnTarget})`,
      );
    }
  }

  if (args.disableKey) {
    const res = await executeCompanionPublishAction(
      { action: "disable", assetKey: args.disableKey, reason: args.reason },
      args.actor,
    );
    console.info(`[companion:publish] disabled ${args.disableKey} -> manifest v${res.manifestState.manifestVersion}`);
  }
  if (args.rollbackKey) {
    const res = await executeCompanionPublishAction(
      { action: "rollback", assetKey: args.rollbackKey, reason: args.reason },
      args.actor,
    );
    console.info(`[companion:publish] rolled back ${args.rollbackKey} -> manifest v${res.manifestState.manifestVersion}`);
  }
  if (args.enableGlobal || args.disableGlobal) {
    const enabled = args.enableGlobal && !args.disableGlobal;
    const res = await executeCompanionPublishAction(
      { action: "toggle_global", enabled, reason: args.reason },
      args.actor,
    );
    console.info(`[companion:publish] global_enabled=${enabled} -> manifest v${res.manifestState.manifestVersion}`);
  }
  if (args.status || (!dirs.length && !args.disableKey && !args.rollbackKey && !args.enableGlobal && !args.disableGlobal)) {
    const summary = await getCompanionCatalogSummary();
    console.log(JSON.stringify({
      cdn: summary.cdn,
      manifestState: summary.manifestState,
      activePacks: Object.keys(summary.manifest.packs),
      totalVersions: summary.packs.length,
    }, null, 2));
  }
} finally {
  await pool.end();
}
