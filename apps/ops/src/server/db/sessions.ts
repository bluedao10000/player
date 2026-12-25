import { timeouts } from "../timeouts";
import { z } from "zod";
import { inTransaction } from "./postgres";
import { OpsError, parseOps, uuid } from "./validation";

const leaseTime = z.iso.datetime({ precision: 3 });
const entriesText = z.string().refine((value) => !value.includes("\0"));
type SessionRow = { entries_jsonl: string; locked_until: Date };

export async function acquireSession(sessionId: string, resume: boolean): Promise<{ entries: string; lease: string }> {
  const id = parseOps(uuid, sessionId);
  const existing = parseOps(z.boolean(), resume);
  return inTransaction(async (client) => {
    if (!existing) {
      const inserted = await client.query<SessionRow>(`
        INSERT INTO growth.pi_sessions (session_id, locked_until)
        VALUES ($1, date_trunc('milliseconds', clock_timestamp()) + ($2::integer * interval '1 millisecond'))
        ON CONFLICT (session_id) DO NOTHING
        RETURNING entries_jsonl, locked_until
      `, [id, timeouts().leaseMs]);
      const session = inserted.rows[0];
      if (!session) throw new OpsError(409, "会话标识已使用");
      return { entries: session.entries_jsonl, lease: session.locked_until.toISOString() };
    }

    const locked = await client.query("SELECT session_id FROM growth.pi_sessions WHERE session_id = $1 FOR UPDATE", [id]);
    if (!locked.rowCount) throw new OpsError(404, "会话不存在");
    const renewed = await client.query<SessionRow>(`
      UPDATE growth.pi_sessions
      SET locked_until = date_trunc('milliseconds', greatest(clock_timestamp(), updated_at)) + ($2::integer * interval '1 millisecond'),
        updated_at = clock_timestamp()
      WHERE session_id = $1 AND (locked_until IS NULL OR locked_until <= clock_timestamp())
      RETURNING entries_jsonl, locked_until
    `, [id, timeouts().leaseMs]);
    const session = renewed.rows[0];
    if (!session) throw new OpsError(409, "会话正在处理上一轮请求");
    return { entries: session.entries_jsonl, lease: session.locked_until.toISOString() };
  });
}

export async function finishSession(sessionId: string, lease: string, entries?: string): Promise<void> {
  const id = parseOps(uuid, sessionId);
  const fence = parseOps(leaseTime, lease);
  const contents = parseOps(entriesText.optional(), entries);
  await inTransaction(async (client) => {
    await client.query("SELECT session_id FROM growth.pi_sessions WHERE session_id = $1 FOR UPDATE", [id]);
    const finished = await client.query(`
      UPDATE growth.pi_sessions
      SET entries_jsonl = COALESCE($3::text, entries_jsonl),
        locked_until = NULL,
        updated_at = greatest(clock_timestamp(), locked_until - ($4::integer * interval '1 millisecond') + interval '1 millisecond')
      WHERE session_id = $1 AND locked_until = $2::timestamptz AND locked_until > clock_timestamp()
    `, [id, fence, contents, timeouts().leaseMs]);
    // Advancing updated_at by this bound keeps successive fences distinct within one millisecond.
    if (!finished.rowCount) throw new OpsError(409, "会话租约已失效");
  });
}
