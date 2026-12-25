// Run from a fresh clone with Node 24 and npm 11. No global project tools needed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("./", import.meta.url)));

function npm(args, env = process.env) {
  const run = spawnSync("npm", args, { env, stdio: "inherit", shell: process.platform === "win32" });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exit(run.status ?? 1);
}

// npm can leave executables in place after a failed install. Record only completed installs.
const marker = "node_modules/.folio-ops-ready";
const fingerprint = createHash("sha256")
  .update([process.platform, process.arch, process.versions.modules].join("/"))
  .update(readFileSync("package.json"))
  .update(readFileSync("package-lock.json"))
  .digest("hex");
const installOnly = process.argv.includes("--install-only");
const ready = existsSync("node_modules/.bin/tsx") && existsSync(marker)
  && readFileSync(marker, "utf8") === fingerprint;

if (installOnly || !ready) {
  // Keep sharp on its platform binaries even when Homebrew's libvips is discoverable.
  const env = { ...process.env, SHARP_IGNORE_GLOBAL_LIBVIPS: "1" };
  delete env.npm_config_build_from_source;
  delete env.NPM_CONFIG_BUILD_FROM_SOURCE;
  npm(["ci", "--include=optional", "--include=dev", "--no-fund", "--no-audit"], env);
  const check = spawnSync(process.execPath, ["-e", "require('sharp')"], { stdio: "inherit" });
  if (check.error) throw check.error;
  if (check.status !== 0) process.exit(check.status ?? 1);
  writeFileSync(marker, fingerprint);
}
if (!installOnly) npm(["run", "demo"]);
