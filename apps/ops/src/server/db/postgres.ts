import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import { OpsError } from "./validation";

const requestPool = new AsyncLocalStorage<Pool>();
let localPool: Pool | undefined;

function makePool(connectionString: string, options: PoolConfig = {}): Pool {
  const db = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    query_timeout: 15_000,
    ...options,
  });
  db.on("error", () => {
    // The pool replaces dropped idle connections on demand.
  });
  return db;
}

function localConnectionString(): string {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new OpsError(503, "数据库未配置");
  return connectionString;
}

function currentPool(): Pool {
  const scoped = requestPool.getStore();
  if (scoped) return scoped;
  localPool ??= makePool(localConnectionString(), {
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 15_000,
  });
  return localPool;
}

export const pool: Pick<Pool, "query" | "connect" | "end"> = {
  get query() {
    const db = currentPool();
    return db.query.bind(db) as Pool["query"];
  },
  get connect() {
    const db = currentPool();
    return db.connect.bind(db) as Pool["connect"];
  },
  get end() {
    const db = currentPool();
    return db.end.bind(db) as Pool["end"];
  },
};

export async function withDatabase<T>(connectionString: string, work: () => Promise<T>): Promise<T> {
  if (!connectionString) throw new OpsError(503, "数据库未配置");
  // Hyperdrive sockets belong to the current Worker request.
  const db = makePool(connectionString);
  try {
    return await requestPool.run(db, work);
  } finally {
    await db.end();
  }
}

type Database = Pick<PoolClient, "query">;
export type { Database };

export function requireDatabase(): void {
  if (!requestPool.getStore()) localConnectionString();
}

export async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  requireDatabase();
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function migrate(): Promise<void> {
  requireDatabase();
  const migrations = path.join(process.cwd(), "database/migrations");
  const [schema, upgrade] = await Promise.all([
    readFile(path.join(migrations, "001_growth_ops.sql"), "utf8"),
    readFile(path.join(migrations, "000_upgrade_v1.sql"), "utf8"),
  ]);
  const marker = "-- @upgrade-v1";
  if (!schema.includes(marker)) throw new Error("Missing schema upgrade marker");
  const sql = schema.replace(marker, () => upgrade);
  const client = await pool.connect();
  try {
    await client.query(sql);
    await client.query(await readFile(path.join(migrations, "002_references.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "003_discovery.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "004_newsroom.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "005_batch.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "006_pack_delete_grants.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "007_harness.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "008_companion_packs.sql"), "utf8"));
    await client.query(await readFile(path.join(migrations, "009_pack_conversions.sql"), "utf8"));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
