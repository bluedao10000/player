import { discoveryCall } from "../db/bridge";
import { localDiscovery } from "../db/discovery";
import type { DiscoveryStore } from "./persistence";

export function persistence(): DiscoveryStore {
  if (process.env.OPS_DB_BRIDGE !== "1") return localDiscovery;
  return {
    start: (...args) => discoveryCall("start", ...args),
    seed: (...args) => discoveryCall("seed", ...args),
    claim: (...args) => discoveryCall("claim", ...args),
    snapshots: (...args) => discoveryCall("snapshots", ...args),
    complete: (...args) => discoveryCall("complete", ...args),
    fail: (...args) => discoveryCall("fail", ...args),
    finish: (...args) => discoveryCall("finish", ...args),
    board: (...args) => discoveryCall("board", ...args),
    task: (...args) => discoveryCall("task", ...args),
    reserve: (...args) => discoveryCall("reserve", ...args),
    finalize: (...args) => discoveryCall("finalize", ...args),
    unlock: (...args) => discoveryCall("unlock", ...args),
    mailReady: (...args) => discoveryCall("mailReady", ...args),
    deliveries: (...args) => discoveryCall("deliveries", ...args),
    beginDelivery: (...args) => discoveryCall("beginDelivery", ...args),
    finishDelivery: (id, lease, now, status, reason, providerId) => {
      if (providerId !== undefined) return discoveryCall("finishDelivery", id, lease, now, status, reason ?? null, providerId);
      if (reason !== undefined && reason !== null) return discoveryCall("finishDelivery", id, lease, now, status, reason);
      return discoveryCall("finishDelivery", id, lease, now, status);
    },
    mailWarning: (...args) => discoveryCall("mailWarning", ...args),
  };
}
