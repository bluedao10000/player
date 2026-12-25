import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { HarnessTaskFamily } from "../src/server/harness";

for (const filename of [".env.local", ".env"]) {
  if (existsSync(filename)) process.loadEnvFile(filename);
}

const { pool } = await import("../src/server/db/postgres");
const {
  autoRollbackRelease,
  getReleaseStatus,
  importArtifact,
  promoteRelease,
  rollbackRelease,
} = await import("../src/server/harness");

const [command, ...args] = process.argv.slice(2);
const actor = process.env.HARNESS_ACTOR?.trim() || "cli-operator";

async function main() {
  switch (command) {
    case "import": {
      const [filePath] = args;
      if (!filePath) throw new Error("usage: harness-release.ts import <artifact.json>");
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      console.log(JSON.stringify(await importArtifact(raw, actor), null, 2));
      return;
    }
    case "status": {
      const [family] = args;
      console.log(JSON.stringify(await getReleaseStatus(family as HarnessTaskFamily | undefined), null, 2));
      return;
    }
    case "promote": {
      const [taskFamily, runId, rawPercent, ...reasonParts] = args;
      const canaryPercent = Number(rawPercent);
      const reason = reasonParts.join(" ").trim() || "CLI canary promote";
      if (!taskFamily || !runId || !Number.isInteger(canaryPercent)) {
        throw new Error("usage: harness-release.ts promote <role-dialogue|story-qa> <runId> <canaryPercent> [reason]");
      }
      console.log(JSON.stringify(await promoteRelease({ taskFamily, runId, canaryPercent, reason }, actor), null, 2));
      return;
    }
    case "rollback": {
      const [taskFamily, ...reasonParts] = args;
      const reason = reasonParts.join(" ").trim() || "CLI manual rollback";
      if (!taskFamily) throw new Error("usage: harness-release.ts rollback <role-dialogue|story-qa> [reason]");
      console.log(JSON.stringify(await rollbackRelease({ taskFamily, reason }, actor), null, 2));
      return;
    }
    case "auto-rollback": {
      const [telemetryPath] = args;
      if (!telemetryPath) throw new Error("usage: harness-release.ts auto-rollback <telemetry.json>");
      const raw = JSON.parse(await readFile(telemetryPath, "utf8")) as unknown;
      console.log(JSON.stringify(await autoRollbackRelease(raw, actor), null, 2));
      return;
    }
    default:
      throw new Error("usage: harness-release.ts <import|status|promote|rollback|auto-rollback> ...");
  }
}

try {
  await main();
} finally {
  await pool.end();
}
