// Runs in an isolated Ops job. Only locally attested staging files can reach the reader.
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { pool } from "../src/server/db/postgres";
import {
  autoRollbackRelease, canPromoteArtifact, getReleaseStatus, importArtifact,
  parseAndVerifyArtifact, promoteRelease, type EvalArtifact, type ReleasePointer,
} from "../src/server/harness";

const actor = "harness-controller";
const safeId = /^srun-[a-zA-Z0-9_-]{1,100}$/;
const dir = process.env.HARNESS_RUNS_DIR || "/runs";

async function localRun(id: string) {
  if (!safeId.test(id)) throw Error("invalid run ID");
  const artifact = parseAndVerifyArtifact(JSON.parse(await readFile(dir + "/" + id + ".json", "utf8")));
  if (artifact.runId !== id) throw Error("run ID mismatch");
  return artifact;
}

function eligible(a: EvalArtifact) {
  return canPromoteArtifact(a).allowed &&
    ["baselineComplete", "holdoutNoRegression", "requiredMetricsComplete", "candidateWins"].every(k => a.qualityGate.checks[k]) &&
    Object.values(a.qualityGate.checks).every(Boolean) &&
    a.selectedCandidateId !== a.baselineCandidateId &&
    a.candidateSummary.candidateId === a.selectedCandidateId &&
    a.baselineSummary.candidateId === a.baselineCandidateId &&
    a.candidateSummary.total === a.baselineSummary.total &&
    [a.candidateSummary, a.baselineSummary].every(s => s.total > 0 && s.total === s.completed &&
      s.holdoutTotal > 0 && !s.errors && !s.timeouts && !s.holdoutErrors) &&
    a.metrics.compositeDelta > 0 && !!a.candidateConfig.model &&
    Object.keys(a.candidateConfig.parameters ?? {}).length > 0;
}

async function ingest(id: string) {
  const a = await localRun(id);
  const { created } = await importArtifact(a, actor);
  console.error(a.taskFamily, id, a.stagingStatus, a.qualityGate.status, created ? "imported" : "already imported");
  // Replay, failed gates and an ongoing rollout must never start a new canary.
  if (!created || !eligible(a)) return;
  const [p] = (await getReleaseStatus(a.taskFamily)).pointers;
  if (p.activeCandidateId !== "baseline" || p.canaryPercent !== 0) return;
  await promoteRelease({
    taskFamily: a.taskFamily, runId: id, canaryPercent: 5,
    expectedVersion: p.version, reason: "真实评测通过，按会话启动 5% 灰度",
  }, actor);
}

type Counts = {ok: number, error: number, timeout: number};
async function watch(p: ReleasePointer, counts?: Counts) {
  if (!p.activeRunId || p.canaryPercent <= 0 || !counts) return;
  const sampleSize = counts.ok + counts.error + counts.timeout;
  const r = await autoRollbackRelease({
    taskFamily: p.taskFamily, expectedVersion: p.version, sampleSize,
    errorRate: (counts.error + counts.timeout) / sampleSize,
    timeoutRate: counts.timeout / sampleSize, reason: "最近 15 分钟的真实候选请求",
  }, actor);
  console.error(p.taskFamily, p.activeRunId, counts, r.rolledBack ? "rolled back" : "observed");
}

async function release(p: ReleasePointer) {
  if (p.state !== "canary" && p.state !== "active") return [];
  if (!p.activeRunId || p.canaryPercent <= 0 || p.activeCandidateId === "baseline") return [];
  const a = await localRun(p.activeRunId);
  if (!eligible(a) || p.activeArtifactSha256 !== a.artifactSha256 ||
      p.taskFamily !== a.taskFamily || p.activeCandidateId !== a.selectedCandidateId) {
    throw Error("unattested release pointer");
  }
  // The Go evaluator renders this text using the same ApplyCandidatePrompt as staging.
  const suffix = await readFile(dir + "/" + a.artifactSha256 + ".suffix", "utf8");
  if (!suffix.trim()) throw Error("missing evaluated prompt");
  return [{taskFamily: p.taskFamily, runId: p.activeRunId, canaryPercent: p.canaryPercent,
    model: a.candidateConfig.model, suffix}];
}

async function main() {
  const observed = new Map<string, Counts>();
  for await (const line of createInterface({ input: process.stdin })) {
    const match = /^harness_turn family=(role-dialogue|story-qa) run=(srun-[\w-]+) outcome=(ok|error|timeout)$/.exec(line);
    if (!match) continue;
    const key = match[1] + "/" + match[2];
    const c = observed.get(key) ?? { ok: 0, error: 0, timeout: 0 };
    c[match[3] as keyof Counts]++;
    observed.set(key, c);
  }
  for (const id of process.argv.slice(2)) await ingest(id);
  for (const p of (await getReleaseStatus()).pointers) {
    await watch(p, observed.get(p.taskFamily + "/" + p.activeRunId));
  }
  const releases = [];
  for (const p of (await getReleaseStatus()).pointers) {
    try { releases.push(...await release(p)); }
    catch { console.error(p.taskFamily, "unverified or unavailable local run, using baseline"); }
  }
  console.log(JSON.stringify({expiresAt: new Date(Date.now() + 120000).toISOString(), releases}));
}

try { await main(); }
catch { console.error("Harness sync failed. Check DB, run identity and artifact integrity."); process.exitCode = 1; }
finally { await pool.end(); }
