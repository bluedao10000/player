const { setTimeout: wait } = require("node:timers/promises");
async function work() {
  if (!process.env.CRON_SECRET) {
    console.warn("batch worker disabled: missing credential");
    return;
  }
  for (;;) {
    try {
      const res = await fetch("http://127.0.0.1:" + process.env.PORT + "/api/internal/batches", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.CRON_SECRET },
        signal: AbortSignal.timeout(24 * 60 * 1000),
      });
      if (res.ok && (await res.json()).worked) continue;
      if (!res.ok) console.warn("batch worker", res.status);
    } catch {
      console.warn("batch worker waiting for app");
    }
    await wait(process.env.OPS_DEMO === "1" ? 300 : 4000);
  }
}
work();
