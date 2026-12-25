import EmbeddedPostgres from "embedded-postgres";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export async function freePort(): Promise<number> {
  const socket = createServer();
  await new Promise<void>((ok, fail) => socket.once("error", fail).listen(0, "127.0.0.1", ok));
  const addr = socket.address();
  await new Promise<void>((ok) => socket.close(() => ok()));
  if (!addr || typeof addr === "string") throw Error("未分配到本地端口");
  return addr.port;
}

/** A throwaway cluster by default. Only a caller-specified directory survives stop(). */
export async function startPostgres(dir?: string) {
  const root = dir ? resolve(dir) : await mkdtemp(join(tmpdir(), "folio-pg-"));
  await mkdir(root, { recursive: true, mode: 0o700 });
  const databaseDir = join(root, "pgdata");
  const passwordFile = join(root, "pg.secret");
  if (!existsSync(passwordFile)) {
    await writeFile(passwordFile, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  }
  const password = await readFile(passwordFile, "utf8");
  const port = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir, port, user: "postgres", password,
    persistent: true, authMethod: "scram-sha-256", autoRehydrateSymlinks: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-h", "127.0.0.1", "-k", "", "-c", "max_connections=40"],
    onLog: () => {},
  });
  if (!existsSync(join(databaseDir, "PG_VERSION"))) await pg.initialise();
  await pg.start();
  const url = new URL("postgresql://127.0.0.1/postgres");
  url.username = "postgres";
  url.password = password;
  url.port = String(port);
  let stopped = false;
  return {
    url: url.href,
    async stop() {
      if (stopped) return;
      stopped = true;
      await pg.stop();
      if (!dir) await rm(root, { recursive: true, force: true });
    },
  };
}
