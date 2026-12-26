import { spawn } from "node:child_process";
import { basename } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

/** Own the whole local service process group, including a failed startup. */
export async function startLocalService({ command, args = [], cwd, env, probe, expectedStatus = 200,
  startupTimeoutMs = 30_000, shutdownTimeoutMs = 5_000, killTimeoutMs = 2_000, onOutput = () => {} }) {
  const grouped = process.platform !== "win32";
  const child = spawn(command, args, { cwd, env, detached: grouped, stdio: ["ignore", "pipe", "pipe"] });
  let didClose = false, startupError;
  child.once("close", () => { didClose = true; });
  child.once("error", error => { startupError = error; onOutput(error.message); });
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);
  const alive = () => child.exitCode === null && child.signalCode === null && !startupError;
  // A group may outlive its leader even when no descendant inherits our pipes.
  const signal = name => {
    if (!child.pid || (!grouped && didClose)) return false;
    try {
      return grouped ? process.kill(-child.pid, name) : child.kill(name);
    } catch (error) {
      if (error.code === "ESRCH") return false;
      throw error;
    }
  };
  async function waitForShutdown(timeout) {
    const deadline = Date.now() + timeout;
    while (!didClose || (grouped && signal(0))) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await pause(Math.min(25, remaining));
    }
    return true;
  }
  let stopping;
  const stop = () => stopping ??= shutdown();
  async function shutdown() {
    if (!child.pid) return;
    signal("SIGTERM");
    if (await waitForShutdown(shutdownTimeoutMs)) return;
    signal("SIGKILL");
    if (await waitForShutdown(killTimeoutMs)) return;
    // Do not let an inherited pipe prevent the failed runner from exiting.
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
    throw new Error(basename(command) + " did not close after SIGKILL");
  }
  let lastStatus;
  try {
    const deadline = Date.now() + startupTimeoutMs;
    while (alive() && Date.now() < deadline) {
      const response = await fetch(probe, {
        redirect: "manual",
        signal: AbortSignal.timeout(Math.max(1, Math.min(2_000, deadline - Date.now()))),
      }).catch(() => undefined);
      if (response) {
        lastStatus = response.status;
        await response.body?.cancel();
        if (alive() && response.status === expectedStatus) return { stop };
      }
      if (alive() && Date.now() < deadline) await pause(Math.min(100, deadline - Date.now()));
    }
    throw new Error(basename(command) + " startup failed: expected HTTP " + expectedStatus +
      ", last HTTP " + (lastStatus ?? "unreachable") + (startupError ? "; " + startupError.message : ""));
  } catch (error) {
    try { await stop(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], "Service startup and cleanup failed"); }
    throw error;
  }
}
