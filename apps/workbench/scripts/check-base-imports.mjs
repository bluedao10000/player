#!/usr/bin/env node
/**
 * 依赖方向检查：@ui-sdk/* 只允许出现在 src/ui/（基座适配层）。
 * 任何业务/组件文件直接依赖 ui-sdk 都会使基座替换成本失控。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(root, "src");
const ALLOWED_DIR = join(SRC, "ui");
const PATTERN = /from\s+["']@ui-sdk\//;

const violations = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      walk(p);
    } else if (/\.(ts|tsx)$/.test(name)) {
      if (p.startsWith(ALLOWED_DIR)) continue;
      const lines = readFileSync(p, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (PATTERN.test(line)) {
          violations.push(`${relative(root, p)}:${i + 1}  ${line.trim()}`);
        }
      });
    }
  }
}

walk(SRC);

if (violations.length > 0) {
  console.error(
    "✗ @ui-sdk/* 仅允许从 src/ui/ 导入（请改用 @/ui 适配层）：\n",
    violations.join("\n  "),
  );
  process.exit(1);
}
console.log("✓ 基座依赖方向检查通过（@ui-sdk 仅出现在 src/ui/）");
