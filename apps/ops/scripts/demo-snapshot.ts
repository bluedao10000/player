import type { OpsEvent } from "../src/contracts/ops-types";

/** Install a single historical fixture in an empty, isolated demo cluster. Never runs on production startup. */
export async function installDemoSnapshot(localUrl: string) {
  if (process.env.OPS_DEMO !== "1" || localUrl !== process.env.DATABASE_URL ||
      new URL(localUrl).hostname !== "127.0.0.1") throw Error("演示数据要求本机隔离数据库");
  const { store, pool } = await import("../src/server/db");
  if ((await store.list()).length > 0) return;
  const { runChat } = await import("../src/server/pi");
  const events: OpsEvent[] = [];
  await runChat({ provider: "gemini", mode: "studio", channel: "bilibili", message: "/pack 星际牛仔" },
    event => events.push(event), AbortSignal.timeout(40_000));
  const draft = events.findLast(e => e.type === "artifact" && e.artifact.kind === "pack");
  if (draft?.type !== "artifact" || draft.artifact.kind !== "pack" || events.some(e => e.type === "error")) {
    throw Error("本机历史演示样本初始化失败");
  }
  const pack = draft.artifact.pack;
  if (pack.workSlug !== "cowboy-bebop-tv" || pack.status !== "DRAFT") {
    throw Error("演示样本状态异常");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE growth.packs SET status='PUBLISHED', version=version+1,
        created_at=now()-interval '1 day', published_at=now()-interval '1 day'
        WHERE id=$1 AND status='DRAFT'`, [pack.id]);
    await client.query(`UPDATE growth.pack_links SET clicks=200, guest_turn1_users=118,
        guest_turn2_users=71, registered_users=19, external_post_url=$2, synced_at=now()
        WHERE pack_id=$1`, [pack.id, "https://example.test/posts/folio-ops-demo"]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
