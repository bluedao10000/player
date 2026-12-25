import { isolateDemo } from "./demo-env";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { once } from "node:events";
import { startPostgres } from "./postgres";

const root = resolve(".local/demo");
const database = await startPostgres(root);
try {
  isolateDemo(root, database.url);
  const { migrate, pool } = await import("../src/server/db/postgres");
  try {
    await migrate();
    const { installDemoSnapshot } = await import("./demo-snapshot");
    await installDemoSnapshot(database.url);
  } finally {
    await pool.end();
  }
  const mode = process.argv.includes("--production-build") ? "start" : "dev";
  const child = spawn(process.execPath, [
    "node_modules/next/dist/bin/next", mode, "-H", "127.0.0.1", "-p", process.env.PORT || "3000",
  ], { stdio: "inherit" });
  const shutdown = () => child.kill("SIGTERM");
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 0;
} finally {
  await database.stop();
}
