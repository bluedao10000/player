import { existsSync } from "node:fs";

for (const filename of [".env.local", ".env"]) {
  if (existsSync(filename)) process.loadEnvFile(filename);
}
const { migrate, pool } = await import("../src/server/db/postgres");
try {
  await migrate();
  console.info("Folio Ops · growth 迁移完成");
} finally {
  await pool.end();
}
