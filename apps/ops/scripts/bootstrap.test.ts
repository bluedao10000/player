import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the launcher retries a partial install and reuses a successful install", { skip: process.platform === "win32" }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "folio-bootstrap-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "ops");
  const bin = join(root, "bin");
  mkdirSync(app);
  mkdirSync(bin);
  copyFileSync(new URL("../start.mjs", import.meta.url), join(app, "start.mjs"));
  for (const file of ["package.json", "package-lock.json"]) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(app, file));
  }

  writeFileSync(join(bin, "npm"), `#!/bin/sh
set -e
printf '%s\\n' "$*" >> npm.log
if [ "$1" = ci ]; then
  if [ "$SHARP_IGNORE_GLOBAL_LIBVIPS" != 1 ] || [ -n "$npm_config_build_from_source" ]; then
    echo "Unexpected sharp install environment" >&2
    exit 2
  fi
  mkdir -p node_modules/.bin
  touch node_modules/.bin/tsx
  if [ "$FOLIO_TEST_FAIL_INSTALL" = 1 ]; then
    exit 27
  fi
  ln -s "$FOLIO_TEST_SHARP" node_modules/sharp
fi
`, { mode: 0o755 });

  const launch = (failInstall: boolean) => spawnSync(process.execPath, [join(app, "start.mjs")], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      SHARP_IGNORE_GLOBAL_LIBVIPS: "0",
      npm_config_build_from_source: "true",
      FOLIO_TEST_FAIL_INSTALL: failInstall ? "1" : "0",
      FOLIO_TEST_SHARP: fileURLToPath(new URL("../node_modules/sharp", import.meta.url)),
    },
  });
  const calls = () => readFileSync(join(app, "npm.log"), "utf8").trim().split("\n");

  const failed = launch(true);
  assert.ifError(failed.error);
  assert.equal(failed.status, 27, failed.stderr);
  assert(existsSync(join(app, "node_modules/.bin/tsx")));
  const args = calls()[0].split(" ");
  assert.equal(args[0], "ci");
  assert(args.includes("--include=optional"));
  assert(args.includes("--include=dev"));
  assert.deepEqual(calls(), [args.join(" ")]);

  const retried = launch(false);
  assert.ifError(retried.error);
  assert.equal(retried.status, 0, retried.stderr);
  assert.deepEqual(calls(), [args.join(" "), args.join(" "), "run demo"]);

  const reused = launch(false);
  assert.ifError(reused.error);
  assert.equal(reused.status, 0, reused.stderr);
  assert.deepEqual(calls(), [args.join(" "), args.join(" "), "run demo", "run demo"]);
});
