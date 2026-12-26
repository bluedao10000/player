import type { MetricsUpdate } from "../../contracts/ops-types";
import { inTransaction } from "./postgres";
import { metricsRequest, OpsError, parseOps } from "./validation";

type Snapshot = {
  clicks: number;
  guest_turn1_users: number;
  guest_turn2_users: number;
  guest_turn3_users: number | null;
  claimed_users: number | null;
  registered_users: number;
  synced_at: Date | null;
};

export async function metrics(input: MetricsUpdate[], ignoreStale = false): Promise<void> {
  const { rows } = parseOps(metricsRequest, { rows: input });
  await inTransaction(async (client) => {
    const sorted = [...rows].sort((first, second) => {
      if (first.utmContent < second.utmContent) return -1;
      if (first.utmContent > second.utmContent) return 1;
      return 0;
    });
    for (const row of sorted) {
      const { utmContent, syncedAt, clicks, guestTurn1Users, guestTurn2Users, registeredUsers } = row;
      const result = await client.query<Snapshot>(`
        SELECT clicks, guest_turn1_users, guest_turn2_users, registered_users, guest_turn3_users, claimed_users, synced_at
        FROM growth.pack_links WHERE utm_content = $1 FOR UPDATE
      `, [utmContent]);
      const current = result.rows[0];
      if (!current) {
        if (ignoreStale) continue;
        throw new OpsError(404, "追踪链接不存在");
      }
      const incomingTime = new Date(syncedAt).getTime();
      const currentTime = current.synced_at?.getTime() ?? -Infinity;
      // An older sender cannot supply a trustworthy login total once its
      // two-turn claims exceed the last known total. Skip the entire stale row.
      if (row.claimedUsers === undefined && current.claimed_users !== null && registeredUsers > current.claimed_users) {
        if (ignoreStale) continue;
        throw new OpsError(409, "请同步最新的登录保存人数");
      }
      const previous = [current.clicks, current.guest_turn1_users, current.guest_turn2_users, current.registered_users,
        current.guest_turn3_users ?? -1, current.claimed_users ?? -1];
      const incoming = [clicks, guestTurn1Users, guestTurn2Users, registeredUsers,
        row.guestTurn3Users ?? previous[4], row.claimedUsers ?? previous[5]];
      if (incomingTime === currentTime && incoming.every((count, index) => count === previous[index])) continue;
      if (incomingTime <= currentTime || incoming.some((count, index) => count < previous[index])) {
        if (ignoreStale) continue;
        throw new OpsError(409, "指标快照已过期或与当前记录冲突");
      }

      await client.query(`
        UPDATE growth.pack_links SET clicks = $2, guest_turn1_users = $3, guest_turn2_users = $4,
          registered_users = $5, synced_at = $6,
          guest_turn3_users = coalesce($7, guest_turn3_users), claimed_users = coalesce($8, claimed_users), updated_at = clock_timestamp()
        WHERE utm_content = $1
      `, [utmContent, clicks, guestTurn1Users, guestTurn2Users, registeredUsers, syncedAt, row.guestTurn3Users, row.claimedUsers]);
    }
  });
}
