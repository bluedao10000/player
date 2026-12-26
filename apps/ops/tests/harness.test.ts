import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { isolateDemo } from "../scripts/demo-env";
import { startPostgres } from "../scripts/postgres";
import { authorize, editorEmailHeader } from "../src/server/access";
import {
  STOP_REASON_LABELS,
  aggregateHoldoutDeltas,
  canPromoteArtifact,
  computeArtifactSha256,
  evaluateAutoRollback,
  parseAndVerifyArtifact,
  summarizePromotionBlock,
  type EvalArtifact,
  type HarnessTaskFamily,
  type TraceEvolution,
} from "../src/server/harness";

type DatabaseModule = typeof import("../src/server/db");

let root: string;
let pg: Awaited<ReturnType<typeof startPostgres>>;
let db: DatabaseModule;

function buildArtifact(overrides: Partial<EvalArtifact> = {}): EvalArtifact {
  const family: HarnessTaskFamily = overrides.taskFamily ?? "role-dialogue";
  const base: Omit<EvalArtifact, "artifactSha256"> = {
    schemaVersion: "folio-harness-artifact/v1",
    runId: overrides.runId ?? `srun-${family}-001`,
    createdAt: overrides.createdAt ?? "2026-12-21T07:00:00Z",
    taskFamily: family,
    source: overrides.source ?? "staging",
    manifestId: overrides.manifestId ?? `${family}-propose-compose-001`,
    manifestHash: overrides.manifestHash ?? "a".repeat(64),
    fixtureSetId: overrides.fixtureSetId ?? `${family}-v1`,
    trainingHash: overrides.trainingHash ?? "b".repeat(64),
    selectedCandidateId: overrides.selectedCandidateId ?? "cand-1111222233334444",
    baselineCandidateId: overrides.baselineCandidateId ?? "cand-0000000000000000",
    candidateConfig: overrides.candidateConfig ?? {
      promptVersion: family === "role-dialogue" ? "roleplay-main" : "exploration-main",
      strategy: `${family}-staging-v1`,
      model: "codex/staging-model",
      parameters: family === "role-dialogue" ? { voice_cadence: "warm" } : { citation_boundary: "strict" },
    },
    qualityGate: overrides.qualityGate ?? {
      status: "PASS",
      checks: {
        selected: true,
        candidateEvaluated: true,
        holdoutEvaluated: true,
        candidateErrors: true,
        holdoutErrors: true,
        compositeScore: true,
        metricScore: true,
        candidateWins: true,
      },
    },
    stagingStatus: overrides.stagingStatus ?? "PASS",
    ...(overrides.stagingReasons ? { stagingReasons: overrides.stagingReasons } : {}),
    baselineSummary: overrides.baselineSummary ?? {
      candidateId: "cand-0000000000000000",
      total: 2,
      completed: 2,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 1,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: family === "role-dialogue" ? { voice: 0.72, emotion: 0.7, empathy: 0.71, characterConsistency: 0.73 } : { evidence: 0.74, citationSafety: 0.85 },
      compositeScore: family === "role-dialogue" ? 0.715 : 0.795,
      latency: {
        ttft: { samples: 2, avgMs: 140, p50Ms: 140, p95Ms: 160, maxMs: 160 },
        total: { samples: 2, avgMs: 420, p50Ms: 420, p95Ms: 460, maxMs: 460 },
      },
    },
    candidateSummary: overrides.candidateSummary ?? {
      candidateId: overrides.selectedCandidateId ?? "cand-1111222233334444",
      total: 2,
      completed: 2,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 1,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: family === "role-dialogue" ? { voice: 0.94, emotion: 0.92, empathy: 0.95, characterConsistency: 0.93 } : { evidence: 0.96, citationSafety: 1.0 },
      compositeScore: family === "role-dialogue" ? 0.935 : 0.98,
      latency: {
        ttft: { samples: 2, avgMs: 110, p50Ms: 110, p95Ms: 130, maxMs: 130 },
        total: { samples: 2, avgMs: 360, p50Ms: 360, p95Ms: 400, maxMs: 400 },
      },
    },
    pairwise: overrides.pairwise ?? {
      winner: "candidate",
      compositeDelta: family === "role-dialogue" ? 0.22 : 0.185,
      metricDelta: family === "role-dialogue" ? { voice: 0.22, emotion: 0.22, empathy: 0.24, characterConsistency: 0.2 } : { evidence: 0.22, citationSafety: 0.15 },
      ttftDeltaMs: -30,
      totalLatencyDeltaMs: -60,
      errorRateDelta: 0,
      timeoutRateDelta: 0,
      casesImproved: 2,
      casesRegressed: 0,
      casesTied: 0,
    },
    metrics: overrides.metrics ?? {
      baseline: family === "role-dialogue" ? { voice: 0.72, emotion: 0.7, empathy: 0.71, characterConsistency: 0.73 } : { evidence: 0.74, citationSafety: 0.85 },
      candidate: family === "role-dialogue" ? { voice: 0.94, emotion: 0.92, empathy: 0.95, characterConsistency: 0.93 } : { evidence: 0.96, citationSafety: 1.0 },
      delta: family === "role-dialogue" ? { voice: 0.22, emotion: 0.22, empathy: 0.24, characterConsistency: 0.2 } : { evidence: 0.22, citationSafety: 0.15 },
      baselineComposite: family === "role-dialogue" ? 0.715 : 0.795,
      candidateComposite: family === "role-dialogue" ? 0.935 : 0.98,
      compositeDelta: family === "role-dialogue" ? 0.22 : 0.185,
    },
    latency: overrides.latency ?? {
      baseline: {
        ttft: { samples: 2, avgMs: 140, p50Ms: 140, p95Ms: 160, maxMs: 160 },
        total: { samples: 2, avgMs: 420, p50Ms: 420, p95Ms: 460, maxMs: 460 },
      },
      candidate: {
        ttft: { samples: 2, avgMs: 110, p50Ms: 110, p95Ms: 130, maxMs: 130 },
        total: { samples: 2, avgMs: 360, p50Ms: 360, p95Ms: 400, maxMs: 400 },
      },
    },
    traceSummary: overrides.traceSummary ?? {
      traceSchemaVersion: "folio-trace/v1",
      totalTraces: 4,
      errorTraces: 0,
      holdoutTraces: 2,
    },
  };
  const sha = overrides.artifactSha256 ?? computeArtifactSha256(base as unknown as Record<string, unknown>);
  return { ...base, artifactSha256: sha };
}

function jsonReq(url: string, body?: unknown, email = "ops@example.test"): Request {
  if (body === undefined) {
    return new Request(url, { headers: { [editorEmailHeader]: email } });
  }
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", [editorEmailHeader]: email },
    body: JSON.stringify(body),
  });
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "folio-ops-harness-"));
  pg = await startPostgres(join(root, "postgres"));
  isolateDemo(root, pg.url);
  db = await import("../src/server/db");
  await Promise.all([db.migrate(), db.migrate()]);
});

beforeEach(async () => {
  await db.pool.query("TRUNCATE harness.release_audit, harness.release_pointers, harness.eval_runs RESTART IDENTITY");
  await db.pool.query("INSERT INTO harness.release_pointers (task_family) VALUES ('role-dialogue'), ('story-qa')");
});

after(async () => {
  try {
    await db?.pool.end();
  } finally {
    try {
      await pg?.stop();
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  }
});

test("Harness routes stay behind Ops access middleware and are never public", async () => {
  const env = { OPS_ACCESS_TOKEN: "secret-pass", OPS_ORIGIN: "https://ops.example.test" };
  const authHeader = "Basic " + btoa("ops:secret-pass");

  for (const path of ["/harness", "/api/harness/summary", "/api/harness/runs", "/api/harness/release/status"]) {
    const denied = await authorize(new Request("https://ops.example.test" + path), env);
    assert.ok(denied instanceof Response && denied.status === 401);
    const allowed = await authorize(
      new Request("https://ops.example.test" + path, { headers: { authorization: authHeader } }),
      env,
    );
    assert.ok(!(allowed instanceof Response));
  }

  // Mutations enforce origin and application/json.
  const badOrigin = await authorize(
    new Request("https://ops.example.test/api/harness/release/promote", {
      method: "POST",
      headers: { authorization: authHeader, origin: "https://evil.example.test", "content-type": "application/json" },
    }),
    env,
  );
  assert.ok(badOrigin instanceof Response && badOrigin.status === 403);
});

test("Artifact verifier catches tampering, sensitive keys, and leaked secrets", () => {
  const valid = buildArtifact();
  assert.equal(parseAndVerifyArtifact(valid).runId, valid.runId);

  const tampered = { ...valid, stagingStatus: "FAIL" as const };
  assert.throws(() => parseAndVerifyArtifact(tampered), /artifactSha256/);

  const sensitiveKey = buildArtifact({
    candidateConfig: {
      promptVersion: "roleplay-main",
      strategy: "bad",
      parameters: { "Auth-Token": "raw-val" },
    },
  });
  assert.throws(() => parseAndVerifyArtifact(sensitiveKey), /敏感参数键/);

  const leakedSecret = buildArtifact({
    candidateConfig: {
      promptVersion: "roleplay-main",
      strategy: "bad",
      parameters: { style: "Bearer leaked-staging-key-123456" },
    },
  });
  assert.throws(() => parseAndVerifyArtifact(leakedSecret), /敏感凭据/);
});

test("Harness runs API imports immutable artifacts, queries runs/summary, and leaves growth.packs untouched", async () => {
  const runsRoute = await import("../app/api/harness/runs/route");
  const runDetailRoute = await import("../app/api/harness/runs/[runId]/route");
  const summaryRoute = await import("../app/api/harness/summary/route");

  const roleArtifact = buildArtifact({ taskFamily: "role-dialogue", runId: "srun-role-1", selectedCandidateId: "cand-role-1" });
  const storyArtifact = buildArtifact({ taskFamily: "story-qa", runId: "srun-story-1", selectedCandidateId: "cand-story-1" });

  // First import returns 201, identical replay returns 200 idempotently.
  const createRes = await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", roleArtifact));
  assert.equal(createRes.status, 201);
  const replayRes = await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", roleArtifact));
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).created, false);

  // Conflicting artifact for same runId is rejected with 409 (immutability).
  const conflicting = buildArtifact({ taskFamily: "role-dialogue", runId: "srun-role-1", selectedCandidateId: "cand-different" });
  const conflictRes = await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", conflicting));
  assert.equal(conflictRes.status, 409);

  // Import story-qa run.
  const storyRes = await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", storyArtifact));
  assert.equal(storyRes.status, 201);

  // List runs (all and filtered).
  const listAll = await (await runsRoute.GET(jsonReq("http://localhost/api/harness/runs"))).json();
  assert.equal(listAll.runs.length, 2);
  const listStory = await (await runsRoute.GET(jsonReq("http://localhost/api/harness/runs?taskFamily=story-qa"))).json();
  assert.equal(listStory.runs.length, 1);
  assert.equal(listStory.runs[0].runId, "srun-story-1");

  // Get single run + 404 for missing.
  const singleRes = await runDetailRoute.GET(jsonReq("http://localhost/api/harness/runs/srun-role-1"), {
    params: Promise.resolve({ runId: "srun-role-1" }),
  });
  assert.equal(singleRes.status, 200);
  assert.equal((await singleRes.json()).run.artifactSha256, roleArtifact.artifactSha256);

  const missingRes = await runDetailRoute.GET(jsonReq("http://localhost/api/harness/runs/nope"), {
    params: Promise.resolve({ runId: "nope" }),
  });
  assert.equal(missingRes.status, 404);

  // Summary covers both families, default baseline pointers, metrics, latency, and audit.
  const summary = await (await summaryRoute.GET()).json();
  assert.equal(summary.families["role-dialogue"].totalRuns, 1);
  assert.equal(summary.families["story-qa"].totalRuns, 1);
  assert.equal(summary.families["role-dialogue"].pointer.state, "baseline");
  assert.equal(summary.families["role-dialogue"].pointer.activeCandidateId, "baseline");
  assert.equal(summary.families["story-qa"].pointer.canaryPercent, 0);

  // growth.packs remains completely independent and untouched.
  const packCount = await db.pool.query("SELECT count(*)::int AS c FROM growth.packs");
  assert.equal(packCount.rows[0].c, 0);
});

test("Release canary enforces qualityGate+staging PASS, tracks previous pointer, auto-rollbacks, and never deletes artifacts", async () => {
  const runsRoute = await import("../app/api/harness/runs/route");
  const promoteRoute = await import("../app/api/harness/release/promote/route");
  const rollbackRoute = await import("../app/api/harness/release/rollback/route");
  const autoRollbackRoute = await import("../app/api/harness/release/auto-rollback/route");
  const statusRoute = await import("../app/api/harness/release/status/route");

  const failedGate = buildArtifact({
    runId: "srun-fail-gate",
    selectedCandidateId: "cand-fail-gate",
    qualityGate: { status: "FAIL", reasons: ["holdoutErrors check failed"], checks: { holdoutErrors: false } },
  });
  const failedStaging = buildArtifact({
    runId: "srun-fail-staging",
    selectedCandidateId: "cand-fail-staging",
    stagingStatus: "FAIL",
    stagingReasons: ["p95 total latency exceeded"],
  });
  const offlineOnly = buildArtifact({
    runId: "srun-offline-only",
    selectedCandidateId: "cand-offline-only",
    source: "canned-offline",
  });
  const passRun1 = buildArtifact({ runId: "srun-pass-1", selectedCandidateId: "cand-pass-1" });
  const passRun2 = buildArtifact({ runId: "srun-pass-2", selectedCandidateId: "cand-pass-2" });

  for (const a of [failedGate, failedStaging, offlineOnly, passRun1, passRun2]) {
    const res = await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", a));
    assert.equal(res.status, 201);
  }

  // Gate/staging/source checks block promotion (422).
  for (const badRunId of ["srun-fail-gate", "srun-fail-staging", "srun-offline-only"]) {
    const res = await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "role-dialogue",
        runId: badRunId,
        canaryPercent: 10,
        reason: "should be blocked",
      }),
    );
    assert.equal(res.status, 422);
  }

  // Promote passRun1 to 10% canary.
  const p1Res = await promoteRoute.POST(
    jsonReq("http://localhost/api/harness/release/promote", {
      taskFamily: "role-dialogue",
      runId: "srun-pass-1",
      canaryPercent: 10,
      reason: "promote v1 canary",
    }),
  );
  assert.equal(p1Res.status, 200);
  const p1 = (await p1Res.json()).pointer;
  assert.equal(p1.state, "canary");
  assert.equal(p1.canaryPercent, 10);
  assert.equal(p1.activeCandidateId, "cand-pass-1");
  assert.equal(p1.previousCandidateId, "baseline");

  // Promote passRun2 to 25% canary -> previous pointer now points to passRun1.
  const p2Res = await promoteRoute.POST(
    jsonReq("http://localhost/api/harness/release/promote", {
      taskFamily: "role-dialogue",
      runId: "srun-pass-2",
      canaryPercent: 25,
      reason: "promote v2 canary",
    }),
  );
  assert.equal(p2Res.status, 200);
  const p2 = (await p2Res.json()).pointer;
  assert.equal(p2.activeCandidateId, "cand-pass-2");
  assert.equal(p2.previousCandidateId, "cand-pass-1");
  assert.equal(p2.previousRunId, "srun-pass-1");

  const { autoRollbackRelease } = await import("../src/server/harness");
  await assert.rejects(autoRollbackRelease({
    taskFamily: "role-dialogue", expectedVersion: p1.version, errorRate: 1, timeoutRate: 1, sampleSize: 1,
  }, "watch"), /旧版本观测/);

  // Healthy telemetry does NOT trigger auto-rollback.
  const healthyRes = await autoRollbackRoute.POST(
    jsonReq("http://localhost/api/harness/release/auto-rollback", {
      taskFamily: "role-dialogue",
      expectedVersion: p2.version,
      errorRate: 0.01,
      timeoutRate: 0.01,
      baselineComposite: 0.85,
      candidateComposite: 0.90,
      sampleSize: 100,
    }),
  );
  assert.equal(healthyRes.status, 200);
  assert.equal((await healthyRes.json()).rolledBack, false);

  // Pure evaluator check for quality regression threshold.
  const regEval = evaluateAutoRollback(p2, {
    errorRate: 0.0,
    timeoutRate: 0.0,
    baselineComposite: 0.90,
    candidateComposite: 0.80,
  });
  assert.equal(regEval.shouldRollback, true);
  assert.match(regEval.reasons[0], /qualityRegression/);

  // Breached errorRate + timeoutRate triggers automatic rollback to previous pointer (cand-pass-1).
  const alert = {
    taskFamily: "role-dialogue",
    expectedVersion: p2.version,
    errorRate: 0.12,
    timeoutRate: 0.08,
    baselineComposite: 0.90,
    candidateComposite: 0.82,
    sampleSize: 100,
    reason: "canary monitor alert",
  };
  const report = (body: unknown) => autoRollbackRoute.POST(
    jsonReq("http://localhost/api/harness/release/auto-rollback", body),
  );
  assert.equal((await report({ ...alert, expectedVersion: undefined })).status, 400);
  const autoRes = await report(alert);
  assert.equal(autoRes.status, 200);
  const autoPayload = await autoRes.json();
  assert.equal(autoPayload.rolledBack, true);
  assert.equal(autoPayload.pointer.state, "canary");
  assert.equal(autoPayload.pointer.canaryPercent, 10);
  assert.equal(autoPayload.pointer.activeArtifactSha256, passRun1.artifactSha256);
  assert.equal(autoPayload.audit.toCanaryPercent, 10);
  assert.equal(autoPayload.audit.toState, "canary");
  assert.equal(autoPayload.pointer.activeCandidateId, "cand-pass-1");
  assert.equal(autoPayload.pointer.activeRunId, "srun-pass-1");
  assert.equal(autoPayload.audit.action, "auto_rollback");
  // Replaying B's alert must never roll back the restored A.
  assert.equal((await report(alert)).status, 409);

  // Manual rollback returns to baseline.
  const manualRes = await rollbackRoute.POST(
    jsonReq("http://localhost/api/harness/release/rollback", {
      taskFamily: "role-dialogue",
      reason: "manual rollback to baseline",
      expectedVersion: autoPayload.pointer.version,
    }),
  );
  assert.equal(manualRes.status, 200);
  const manualPayload = await manualRes.json();
  assert.equal(manualPayload.pointer.activeCandidateId, "baseline");
  assert.equal(manualPayload.pointer.canaryPercent, 0);
  assert.equal(manualPayload.audit.action, "rollback");

  // Status API returns full audit history AND all 5 immutable artifacts are still preserved.
  const statusRes = await statusRoute.GET(jsonReq("http://localhost/api/harness/release/status?taskFamily=role-dialogue"));
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  const actions = status.audit.map((a: { action: string }) => a.action);
  assert.ok(actions.includes("promote") && actions.includes("auto_rollback") && actions.includes("rollback") && actions.includes("import"));

  const remainingRuns = await db.pool.query("SELECT count(*)::int AS c FROM harness.eval_runs");
  assert.equal(remainingRuns.rows[0].c, 5);
});

async function switchCanary(previousPercent = 10) {
  const { importArtifact, promoteRelease } = await import("../src/server/harness");
  const taskFamily = "role-dialogue";
  const previous = buildArtifact({ runId: "srun-a", selectedCandidateId: "cand-a" });
  const next = buildArtifact({ runId: "srun-b", selectedCandidateId: "cand-b" });
  await importArtifact(previous);
  await importArtifact(next);
  const thresholds = { maxErrorRate: 0.02, maxTimeoutRate: 0.03, maxQualityRegression: 0.04 };
  const { pointer: first } = await promoteRelease({
    taskFamily, runId: previous.runId, canaryPercent: previousPercent, thresholds, reason: "A",
  });
  await promoteRelease({
    taskFamily, runId: next.runId, canaryPercent: 25, reason: "B",
    thresholds: { ...thresholds, maxErrorRate: 0.4 },
  });
  const { pointer: second } = await promoteRelease({
    taskFamily, runId: next.runId, canaryPercent: 50, reason: "expand B",
  });
  return { first, second, taskFamily };
}

test("automatic rollback restores the prior traffic and thresholds, then rolls back again on fresh failures", async () => {
  const { first, second, taskFamily } = await switchCanary();
  const { autoRollbackRelease } = await import("../src/server/harness");
  const breach = { taskFamily, expectedVersion: second.version, errorRate: 1, timeoutRate: 0, sampleSize: 100 };
  const back = await autoRollbackRelease(breach, "watch");
  assert.equal(back.rolledBack, true);
  assert.equal(back.pointer.activeRunId, first.activeRunId);
  assert.equal(back.pointer.state, "canary");
  assert.equal(back.pointer.canaryPercent, 10);
  assert.deepEqual(back.pointer.thresholds, first.thresholds);
  assert.equal(back.pointer.previousCandidateId, "baseline");
  assert.equal(back.audit?.fromCanaryPercent, 50);
  assert.equal(back.audit?.toCanaryPercent, 10);
  await assert.rejects(autoRollbackRelease(breach, "watch"), /旧版本观测/);
  const fallback = await autoRollbackRelease({ ...breach, expectedVersion: back.pointer.version, errorRate: 0.03 }, "watch");
  assert.equal(fallback.rolledBack, true);
  assert.equal(fallback.pointer.canaryPercent, 0);
  assert.equal(fallback.pointer.activeCandidateId, "baseline");
  assert.equal(fallback.pointer.activeRunId, null);
  assert.equal(fallback.pointer.activeArtifactSha256, null);
  assert.equal(fallback.audit?.fromCanaryPercent, 10);
  assert.equal(fallback.audit?.toCanaryPercent, 0);
  assert.equal((await autoRollbackRelease({ ...breach, expectedVersion: fallback.pointer.version })).rolledBack, false);
});

for (const percent of [10, 100]) {
  test(`manual rollback restores a monitored ${percent}% rollout after resizing the replacement`, async () => {
    const { first, second, taskFamily } = await switchCanary(percent);
    const { rollbackRelease, autoRollbackRelease } = await import("../src/server/harness");
    await assert.rejects(rollbackRelease({ taskFamily, expectedVersion: first.version, reason: "stale" }), /版本已变化/);
    const { pointer, audit } = await rollbackRelease({ taskFamily, expectedVersion: second.version, reason: "restore A" });
    assert.equal(pointer.state, first.state);
    assert.equal(pointer.canaryPercent, percent);
    assert.equal(pointer.activeRunId, first.activeRunId);
    assert.deepEqual(pointer.thresholds, first.thresholds);
    assert.equal(audit.action, "rollback");
    assert.equal(audit.toCanaryPercent, percent);
    const fallback = await autoRollbackRelease({ taskFamily, expectedVersion: pointer.version, errorRate: 1, timeoutRate: 1, sampleSize: 100 });
    assert.equal(fallback.rolledBack, true);
    assert.equal(fallback.pointer.activeCandidateId, "baseline");
  });
}

test("a pre-upgrade candidate has no trustworthy previous traffic, so rollback goes to baseline", async () => {
  const { taskFamily } = await switchCanary();
  const { rollbackRelease } = await import("../src/server/harness");
  await db.pool.query("UPDATE harness.release_pointers SET previous_rollout = NULL WHERE task_family = $1", [taskFamily]);
  const { pointer, audit } = await rollbackRelease({ taskFamily, reason: "missing previous rollout" });
  assert.equal(pointer.activeCandidateId, "baseline");
  assert.equal(pointer.canaryPercent, 0);
  assert.equal(pointer.activeRunId, null);
  assert.equal(pointer.activeArtifactSha256, null);
  assert.equal(audit.toCandidateId, "baseline");
});

test("a mismatched run or inconsistent percentage cannot restore a previous candidate", async () => {
  const { autoRollbackRelease } = await import("../src/server/harness");
  for (const patch of [{ runId: "srun-other" }, { canaryPercent: 100 }, { thresholds: {} }]) {
    const { taskFamily, second } = await switchCanary();
    await db.pool.query(
      "UPDATE harness.release_pointers SET previous_rollout = previous_rollout || $1::jsonb WHERE task_family = $2",
      [patch, taskFamily],
    );
    const { pointer } = await autoRollbackRelease({ taskFamily, expectedVersion: second.version, errorRate: 1, timeoutRate: 1, sampleSize: 100 });
    assert.equal(pointer.activeCandidateId, "baseline");
    assert.equal(pointer.canaryPercent, 0);
    assert.equal(pointer.previousRollout, null);
  }
});

test("migration retires legacy unmonitored rollbacks once and preserves active canaries", async () => {
  const { taskFamily, second } = await switchCanary();
  const { getReleaseStatus } = await import("../src/server/harness");
  await db.migrate();
  assert.deepEqual((await getReleaseStatus("role-dialogue")).pointers[0], second);
  await db.pool.query(
    "UPDATE harness.release_pointers SET state = 'rolled_back', canary_percent = 100 WHERE task_family = $1", [taskFamily],
  );
  await db.migrate();
  await db.migrate();
  const { pointers: [pointer], audit } = await getReleaseStatus("role-dialogue");
  assert.equal(pointer.version, second.version + 1);
  assert.equal(pointer.activeCandidateId, "baseline");
  assert.equal(pointer.canaryPercent, 0);
  assert.equal(pointer.previousCandidateId, "baseline");
  assert.equal(pointer.previousRollout, null);
  assert.equal(audit.filter(a => a.action === "auto_rollback").length, 1);
  assert.equal(audit[0].runId, second.activeRunId);
  assert.equal(audit[0].fromCanaryPercent, 100);
  assert.equal(audit[0].toCanaryPercent, 0);
});

function buildEvolutionArtifact(
  family: HarnessTaskFamily,
  overrides: Partial<EvalArtifact> & { evolution?: TraceEvolution } = {},
): EvalArtifact {
  const isRole = family === "role-dialogue";
  const selectedId = overrides.selectedCandidateId ?? (isRole ? "cand-role-r2" : "cand-story-r2");
  const baselineId = overrides.baselineCandidateId ?? "cand-0000000000000000";
  const defaultEvo: TraceEvolution = isRole
    ? {
        maxRounds: 3,
        stopReason: "passed",
        rounds: [
          {
            round: 1,
            candidateId: "cand-role-r1",
            focus: "seed",
            delta: { empathy: -0.04, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 },
            blockers: ["empathy", "compositeScore"],
          },
          {
            round: 2,
            candidateId: selectedId,
            parentCandidateId: "cand-role-r1",
            focus: "empathy",
            delta: { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 },
          },
        ],
      }
    : {
        maxRounds: 3,
        stopReason: "passed",
        rounds: [
          {
            round: 1,
            candidateId: "cand-story-r1",
            focus: "seed",
            delta: { evidence: -0.02, citationSafety: 0 },
            blockers: ["evidence", "compositeScore"],
          },
          {
            round: 2,
            candidateId: selectedId,
            parentCandidateId: "cand-story-r1",
            focus: "evidence",
            delta: { evidence: 0.08, citationSafety: 0 },
          },
        ],
      };

  const baseMetrics: Record<string, number> = isRole
    ? { empathy: 0.83, liveliness: 0.83, voice: 0.83, characterConsistency: 0.83, emotion: 0.83 }
    : { evidence: 0.8, citationSafety: 0.9 };
  const candMetrics: Record<string, number> = isRole
    ? { empathy: 0.94, liveliness: 0.83, voice: 0.83, characterConsistency: 0.83, emotion: 0.83 }
    : { evidence: 0.88, citationSafety: 0.9 };
  const deltaMetrics: Record<string, number> = isRole
    ? { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }
    : { evidence: 0.08, citationSafety: 0 };
  const baseComp = isRole ? 0.83 : 0.85;
  const candComp = isRole ? 0.852 : 0.89;
  const compDelta = isRole ? 0.022 : 0.04;

  const defaultChecks: Record<string, boolean> = {
    selected: true,
    baselineComplete: true,
    candidateEvaluated: true,
    holdoutEvaluated: true,
    candidateErrors: true,
    holdoutErrors: true,
    compositeScore: true,
    metricScore: true,
    requiredMetricsComplete: true,
    candidateWins: true,
    holdoutNoRegression: true,
    holdoutMetricsNoRegression: true,
    evolutionPassed: true,
    ...(isRole
      ? {
          empathyStrictImprovement: true,
          empathyNoRegression: true,
          livelinessNoRegression: true,
          voiceNoRegression: true,
          characterConsistencyNoRegression: true,
          emotionNoRegression: true,
        }
      : {
          evidenceNoRegression: true,
          citationSafetyNoRegression: true,
        }),
  };

  const evolution = overrides.evolution ?? defaultEvo;
  return buildArtifact({
    taskFamily: family,
    runId: overrides.runId ?? `srun-evo-${family}-001`,
    selectedCandidateId: selectedId,
    baselineCandidateId: baselineId,
    qualityGate: overrides.qualityGate ?? { status: "PASS", checks: defaultChecks },
    stagingStatus: overrides.stagingStatus ?? "PASS",
    baselineSummary: overrides.baselineSummary ?? {
      candidateId: baselineId,
      total: 12,
      completed: 12,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 4,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: baseMetrics,
      compositeScore: baseComp,
      latency: {
        ttft: { samples: 12, avgMs: 120, p50Ms: 120, p95Ms: 150, maxMs: 160 },
        total: { samples: 12, avgMs: 400, p50Ms: 400, p95Ms: 450, maxMs: 480 },
      },
    },
    candidateSummary: overrides.candidateSummary ?? {
      candidateId: selectedId,
      total: 12,
      completed: 12,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 4,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: candMetrics,
      compositeScore: candComp,
      latency: {
        ttft: { samples: 12, avgMs: 100, p50Ms: 100, p95Ms: 130, maxMs: 140 },
        total: { samples: 12, avgMs: 360, p50Ms: 360, p95Ms: 410, maxMs: 430 },
      },
    },
    pairwise: overrides.pairwise ?? {
      winner: "candidate",
      compositeDelta: compDelta,
      metricDelta: deltaMetrics,
      ttftDeltaMs: -20,
      totalLatencyDeltaMs: -40,
      errorRateDelta: 0,
      timeoutRateDelta: 0,
      casesImproved: 12,
      casesRegressed: 0,
      casesTied: 0,
    },
    metrics: overrides.metrics ?? {
      baseline: baseMetrics,
      candidate: candMetrics,
      delta: deltaMetrics,
      baselineComposite: baseComp,
      candidateComposite: candComp,
      compositeDelta: compDelta,
    },
    traceSummary: overrides.traceSummary ?? {
      traceSchemaVersion: "folio-trace/v1",
      totalTraces: 24,
      errorTraces: 0,
      holdoutTraces: 8,
      evolution,
    },
    ...(overrides.stagingReasons ? { stagingReasons: overrides.stagingReasons } : {}),
  });
}

test("Evolution double-parse preserves SHA, rejects tampering, strict extra fields, and invalid chains", () => {
  // Legacy non-evolution artifact passes double-parse cleanly without injecting fields.
  const legacy = buildArtifact({ runId: "srun-legacy-double" });
  const legacyParsed1 = parseAndVerifyArtifact(legacy);
  const legacyParsed2 = parseAndVerifyArtifact(legacyParsed1);
  assert.equal(legacyParsed2.artifactSha256, legacy.artifactSha256);
  assert.equal(legacyParsed2.traceSummary.evolution, undefined);

  // Legacy artifact with stray evolutionPassed check is rejected.
  const strayEvolutionCheck = buildArtifact({
    runId: "srun-stray-evo-check",
    qualityGate: {
      status: "PASS",
      checks: { selected: true, evolutionPassed: true },
    },
  });
  assert.throws(() => parseAndVerifyArtifact(strayEvolutionCheck), /无 evolution 记录却包含 qualityGate\.checks\.evolutionPassed/);

  // New evolution artifacts pass double-parse for both task families.
  for (const family of ["role-dialogue", "story-qa"] as const) {
    const evo = buildEvolutionArtifact(family);
    const p1 = parseAndVerifyArtifact(evo);
    const p2 = parseAndVerifyArtifact(p1);
    assert.equal(p2.artifactSha256, evo.artifactSha256);
    assert.equal(p2.traceSummary.evolution?.stopReason, "passed");
  }

  // Tampering evolution without recomputing SHA is rejected.
  const validRole = buildEvolutionArtifact("role-dialogue");
  const tamperedEvo = structuredClone(validRole);
  tamperedEvo.traceSummary.evolution!.stopReason = "budget";
  assert.throws(() => parseAndVerifyArtifact(tamperedEvo), /artifactSha256/);

  // Strict schema rejects undeclared fields inside evolution/round.
  const withExtraField = structuredClone(validRole) as unknown as Record<string, unknown>;
  (withExtraField.traceSummary as Record<string, unknown>).evolution = {
    ...validRole.traceSummary.evolution!,
    rawPrompt: "should not be allowed",
  };
  withExtraField.artifactSha256 = computeArtifactSha256(withExtraField);
  assert.throws(() => parseAndVerifyArtifact(withExtraField), /格式无效/);

  // Over budget (rounds.length > maxRounds).
  const overBudget = buildEvolutionArtifact("role-dialogue", {
    evolution: {
      maxRounds: 1,
      stopReason: "passed",
      rounds: [
        { round: 1, candidateId: "cand-r1", focus: "seed", delta: { empathy: -0.02, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, blockers: ["empathy"] },
        { round: 2, candidateId: "cand-role-r2", parentCandidateId: "cand-r1", focus: "empathy", delta: { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 } },
      ],
    },
  });
  assert.throws(() => parseAndVerifyArtifact(overBudget), /超过 maxRounds 预算/);

  // Broken parent chain.
  const brokenChain = buildEvolutionArtifact("role-dialogue", {
    evolution: {
      maxRounds: 3,
      stopReason: "passed",
      rounds: [
        { round: 1, candidateId: "cand-r1", focus: "seed", delta: { empathy: -0.02, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, blockers: ["empathy"] },
        { round: 2, candidateId: "cand-role-r2", parentCandidateId: "cand-wrong", focus: "empathy", delta: { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 } },
      ],
    },
  });
  assert.throws(() => parseAndVerifyArtifact(brokenChain), /演进链条断裂/);

  // Duplicate candidateId across rounds.
  const dupCandidate = buildEvolutionArtifact("role-dialogue", {
    selectedCandidateId: "cand-dup",
    evolution: {
      maxRounds: 3,
      stopReason: "passed",
      rounds: [
        { round: 1, candidateId: "cand-dup", focus: "seed", delta: { empathy: -0.02, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, blockers: ["empathy"] },
        { round: 2, candidateId: "cand-dup", parentCandidateId: "cand-dup", focus: "empathy", delta: { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 } },
      ],
    },
  });
  assert.throws(() => parseAndVerifyArtifact(dupCandidate), /重复 candidateId/);

  // Final round candidateId mismatch with selectedCandidateId.
  const mismatchedFinal = buildEvolutionArtifact("role-dialogue", {
    selectedCandidateId: "cand-other",
    evolution: {
      maxRounds: 3,
      stopReason: "passed",
      rounds: [
        { round: 1, candidateId: "cand-r1", focus: "seed", delta: { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 } },
      ],
    },
  });
  assert.throws(() => parseAndVerifyArtifact(mismatchedFinal), /selectedCandidateId/);

  // Non-passed stopReason with PASS qualityGate is rejected.
  const nonPassedWithPass = buildEvolutionArtifact("role-dialogue", {
    qualityGate: { status: "PASS", checks: { evolutionPassed: false } },
    evolution: {
      maxRounds: 3,
      stopReason: "plateau",
      rounds: [
        { round: 1, candidateId: "cand-role-r2", focus: "seed", delta: { empathy: 0, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, blockers: ["empathy"] },
      ],
    },
  });
  assert.throws(() => parseAndVerifyArtifact(nonPassedWithPass), /qualityGate\.status 必须为 FAIL/);

  // Empty blockers array must be omitted.
  const emptyBlockers = buildEvolutionArtifact("role-dialogue", {
    evolution: {
      maxRounds: 3,
      stopReason: "passed",
      rounds: [
        { round: 1, candidateId: "cand-role-r2", focus: "seed", delta: { empathy: 0.11, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, blockers: [] },
      ],
    },
  });
  assert.throws(() => parseAndVerifyArtifact(emptyBlockers), /格式无效/);
});

test("Evolution import allows training failures (holdoutTotal=0) while manual & auto promotion enforce strict guards", async () => {
  const runsRoute = await import("../app/api/harness/runs/route");
  const promoteRoute = await import("../app/api/harness/release/promote/route");

  // 1. Technical failure with holdoutTotal=0 and delta={}: import succeeds (201), promotion blocked (422).
  const techFail = buildEvolutionArtifact("role-dialogue", {
    runId: "srun-evo-tech-fail",
    selectedCandidateId: "cand-tech-1",
    qualityGate: {
      status: "FAIL",
      reasons: ["evolution stopReason=technical (evolutionPassed check failed)"],
      checks: { evolutionPassed: false, holdoutEvaluated: false },
    },
    stagingStatus: "FAIL",
    stagingReasons: ["no holdout fixtures evaluated"],
    baselineSummary: {
      candidateId: "cand-0000000000000000",
      total: 8,
      completed: 8,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 0,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: { empathy: 0.83, liveliness: 0.83, voice: 0.83, characterConsistency: 0.83, emotion: 0.83 },
      compositeScore: 0.83,
      latency: {
        ttft: { samples: 8, avgMs: 100, p50Ms: 100, p95Ms: 120, maxMs: 130 },
        total: { samples: 8, avgMs: 300, p50Ms: 300, p95Ms: 350, maxMs: 380 },
      },
    },
    candidateSummary: {
      candidateId: "cand-tech-1",
      total: 8,
      completed: 0,
      errors: 8,
      timeouts: 0,
      holdoutTotal: 0,
      holdoutErrors: 0,
      errorRate: 1,
      timeoutRate: 0,
      compositeScore: 0,
      latency: {
        ttft: { samples: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 },
        total: { samples: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 },
      },
    },
    evolution: {
      maxRounds: 3,
      stopReason: "technical",
      rounds: [{ round: 1, candidateId: "cand-tech-1", focus: "seed", delta: {} }],
    },
  });
  const techRes = await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", techFail));
  assert.equal(techRes.status, 201);
  assert.equal(canPromoteArtifact(techFail).allowed, false);
  const techPromote = await promoteRoute.POST(
    jsonReq("http://localhost/api/harness/release/promote", {
      taskFamily: "role-dialogue",
      runId: "srun-evo-tech-fail",
      canaryPercent: 10,
      reason: "should reject technical fail",
    }),
  );
  assert.equal(techPromote.status, 422);

  // 2. Forged PASS artifact missing required check (holdoutMetricsNoRegression): importable, rejected on manual promote (422).
  const missingCheck = buildEvolutionArtifact("role-dialogue", {
    runId: "srun-evo-missing-check",
    selectedCandidateId: "cand-missing-check",
  });
  delete missingCheck.qualityGate.checks.holdoutMetricsNoRegression;
  missingCheck.artifactSha256 = computeArtifactSha256(missingCheck as unknown as Record<string, unknown>);
  assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", missingCheck))).status, 201);
  assert.equal(canPromoteArtifact(missingCheck).allowed, false);
  assert.equal(
    (await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "role-dialogue",
        runId: "srun-evo-missing-check",
        canaryPercent: 10,
        reason: "should reject missing holdoutMetricsNoRegression",
      }),
    )).status,
    422,
  );

  // 3. Forged PASS artifact with mean/delta mismatch (> 1.5e-6): rejected on manual promote (422).
  const badDelta = buildEvolutionArtifact("role-dialogue", {
    runId: "srun-evo-bad-delta",
    selectedCandidateId: "cand-bad-delta",
  });
  badDelta.metrics.delta!.empathy = 0.25; // candidate 0.94 - baseline 0.83 = 0.11 != 0.25
  badDelta.artifactSha256 = computeArtifactSha256(badDelta as unknown as Record<string, unknown>);
  assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", badDelta))).status, 201);
  assert.equal(canPromoteArtifact(badDelta).allowed, false);
  assert.equal(
    (await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "role-dialogue",
        runId: "srun-evo-bad-delta",
        canaryPercent: 10,
        reason: "should reject delta mismatch",
      }),
    )).status,
    422,
  );

  // 4. Final round training empathy did not strictly improve (0) even if holdout claims PASS: rejected (422).
  const flatTrainEmpathy = buildEvolutionArtifact("role-dialogue", {
    runId: "srun-evo-flat-train",
    selectedCandidateId: "cand-flat-train",
    evolution: {
      maxRounds: 3,
      stopReason: "passed",
      rounds: [
        { round: 1, candidateId: "cand-flat-train", focus: "seed", delta: { empathy: 0, liveliness: 0.05, voice: 0, characterConsistency: 0, emotion: 0 } },
      ],
    },
  });
  assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", flatTrainEmpathy))).status, 201);
  assert.equal(canPromoteArtifact(flatTrainEmpathy).allowed, false);
  assert.equal(
    (await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "role-dialogue",
        runId: "srun-evo-flat-train",
        canaryPercent: 10,
        reason: "should reject flat training empathy",
      }),
    )).status,
    422,
  );

  // 5. Valid role-dialogue evolution with 6-decimal rounding tolerance promotes cleanly (200).
  const validRole = buildEvolutionArtifact("role-dialogue", {
    runId: "srun-evo-role-pass",
    selectedCandidateId: "cand-role-pass",
  });
  validRole.metrics.candidate!.empathy = 0.883333;
  validRole.metrics.baseline!.empathy = 0.83;
  validRole.metrics.delta!.empathy = 0.053333;
  validRole.candidateSummary.metrics!.empathy = 0.883333;
  validRole.metrics.candidateComposite = 0.840667;
  validRole.metrics.baselineComposite = 0.83;
  validRole.metrics.compositeDelta = 0.010667;
  validRole.candidateSummary.compositeScore = 0.840667;
  validRole.artifactSha256 = computeArtifactSha256(validRole as unknown as Record<string, unknown>);
  assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", validRole))).status, 201);
  assert.equal(canPromoteArtifact(validRole).allowed, true);
  assert.equal(
    (await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "role-dialogue",
        runId: "srun-evo-role-pass",
        canaryPercent: 10,
        reason: "valid role evolution promote",
      }),
    )).status,
    200,
  );

  // 6. Valid story-qa evolution promotes cleanly (200), while regressed citationSafety is blocked (422).
  const validStory = buildEvolutionArtifact("story-qa", {
    runId: "srun-evo-story-pass",
    selectedCandidateId: "cand-story-pass",
  });
  assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", validStory))).status, 201);
  assert.equal(
    (await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "story-qa",
        runId: "srun-evo-story-pass",
        canaryPercent: 10,
        reason: "valid story evolution promote",
      }),
    )).status,
    200,
  );

  const badStory = buildEvolutionArtifact("story-qa", {
    runId: "srun-evo-story-regress",
    selectedCandidateId: "cand-story-regress",
  });
  badStory.metrics.candidate!.citationSafety = 0.89;
  badStory.metrics.delta!.citationSafety = -0.01;
  badStory.candidateSummary.metrics!.citationSafety = 0.89;
  badStory.artifactSha256 = computeArtifactSha256(badStory as unknown as Record<string, unknown>);
  assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", badStory))).status, 201);
  assert.equal(
    (await promoteRoute.POST(
      jsonReq("http://localhost/api/harness/release/promote", {
        taskFamily: "story-qa",
        runId: "srun-evo-story-regress",
        canaryPercent: 10,
        reason: "should reject regressed citationSafety",
      }),
    )).status,
    422,
  );

  // Story-qa evolution missing evidenceNoRegression or citationSafetyNoRegression is rejected (422).
  for (const missingKey of ["evidenceNoRegression", "citationSafetyNoRegression"] as const) {
    const missingStoryCheck = buildEvolutionArtifact("story-qa", {
      runId: `srun-evo-story-missing-${missingKey}`,
      selectedCandidateId: `cand-story-missing-${missingKey}`,
    });
    delete missingStoryCheck.qualityGate.checks[missingKey];
    missingStoryCheck.artifactSha256 = computeArtifactSha256(missingStoryCheck as unknown as Record<string, unknown>);
    assert.equal((await runsRoute.POST(jsonReq("http://localhost/api/harness/runs", missingStoryCheck))).status, 201);
    assert.equal(canPromoteArtifact(missingStoryCheck).allowed, false);
    assert.equal(
      (await promoteRoute.POST(
        jsonReq("http://localhost/api/harness/release/promote", {
          taskFamily: "story-qa",
          runId: `srun-evo-story-missing-${missingKey}`,
          canaryPercent: 10,
          reason: `should reject missing ${missingKey}`,
        }),
      )).status,
      422,
    );
  }
});

test("Cross-language Go CLI evolution artifacts pass double-parse and promotion gates", async () => {
  let cliDir = process.env.FOLIO_HARNESS_TEST_ARTIFACT_DIR?.trim();
  if (!cliDir) {
    // The test suite owns root and removes the synthetic artifacts after this run.
    cliDir = await mkdtemp(join(root, "offline-"));
    execFileSync("go", ["run", "./tests/ops-harness", cliDir], { cwd: join(import.meta.dirname, "../../..") });
  }
  const cases: Array<{ file: string; expectPromo: boolean; expectStop: string }> = [
    { file: "empathy.json", expectPromo: true, expectStop: "passed" },
    { file: "voice.json", expectPromo: true, expectStop: "passed" },
    { file: "pass.json", expectPromo: true, expectStop: "passed" },
    { file: "holdout.json", expectPromo: false, expectStop: "validation" },
    { file: "equal.json", expectPromo: false, expectStop: "budget" },
    { file: "technical.json", expectPromo: false, expectStop: "technical" },
  ];
  assert.ok(existsSync(join(cliDir, "pass.json")), `expected Go CLI fixtures in ${cliDir}`);
  for (const c of cases) {
    const raw = JSON.parse(readFileSync(join(cliDir, c.file), "utf8")) as unknown;
    const first = parseAndVerifyArtifact(raw);
    const second = parseAndVerifyArtifact(first);
    assert.equal(second.artifactSha256, first.artifactSha256);
    assert.equal(second.traceSummary.evolution?.stopReason, c.expectStop);
    assert.equal(canPromoteArtifact(second).allowed, c.expectPromo);
  }

  // Regression: holdout.json true holdout voice delta is -0.070 (not overall -0.023333).
  const holdoutRaw = JSON.parse(readFileSync(join(cliDir, "holdout.json"), "utf8")) as unknown;
  const holdoutRun = parseAndVerifyArtifact(holdoutRaw);
  const holdoutAgg = aggregateHoldoutDeltas(holdoutRun);
  assert.equal(holdoutAgg.status, "complete");
  assert.equal(holdoutAgg.actualHoldoutCases, 4);
  assert.ok(Math.abs((holdoutAgg.metricDelta.voice ?? 0) - (-0.07)) < 1e-6);
  assert.ok(Math.abs((holdoutRun.metrics.delta?.voice ?? 0) - (-0.023333)) < 1e-6);

  // Regression: technical.json has 0 holdout -> not_run, and technical copy does not hardcode "未进入最终复核".
  const techRaw = JSON.parse(readFileSync(join(cliDir, "technical.json"), "utf8")) as unknown;
  const techRun = parseAndVerifyArtifact(techRaw);
  assert.equal(aggregateHoldoutDeltas(techRun).status, "not_run");
  assert.ok(!STOP_REASON_LABELS.technical.detail.includes("未进入最终复核"));
  assert.ok(summarizePromotionBlock(techRun).includes("技术故障"));
});

test("Holdout aggregation distinguishes not_run, incomplete, and complete without guessing", () => {
  // Missing pairwise.cases when holdoutTotal > 0 -> incomplete (never guesses from overall metrics).
  const missingCases = buildEvolutionArtifact("role-dialogue", { runId: "srun-holdout-missing" });
  const incomplete = aggregateHoldoutDeltas(missingCases);
  assert.equal(incomplete.status, "incomplete");
  assert.deepEqual(incomplete.metricDelta, {});

  // Complete holdout cases -> aggregates strictly over holdout cases.
  const withCases = buildEvolutionArtifact("role-dialogue", {
    runId: "srun-holdout-complete",
    baselineSummary: {
      candidateId: "cand-0000000000000000",
      total: 4,
      completed: 4,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 2,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: { empathy: 0.8, liveliness: 0.8, voice: 0.8, characterConsistency: 0.8, emotion: 0.8 },
      compositeScore: 0.8,
      latency: {
        ttft: { samples: 4, avgMs: 100, p50Ms: 100, p95Ms: 100, maxMs: 100 },
        total: { samples: 4, avgMs: 200, p50Ms: 200, p95Ms: 200, maxMs: 200 },
      },
    },
    candidateSummary: {
      candidateId: "cand-role-r2",
      total: 4,
      completed: 4,
      errors: 0,
      timeouts: 0,
      holdoutTotal: 2,
      holdoutErrors: 0,
      errorRate: 0,
      timeoutRate: 0,
      metrics: { empathy: 0.85, liveliness: 0.8, voice: 0.77, characterConsistency: 0.8, emotion: 0.8 },
      compositeScore: 0.804,
      latency: {
        ttft: { samples: 4, avgMs: 100, p50Ms: 100, p95Ms: 100, maxMs: 100 },
        total: { samples: 4, avgMs: 200, p50Ms: 200, p95Ms: 200, maxMs: 200 },
      },
    },
    pairwise: {
      winner: "candidate",
      compositeDelta: 0.004,
      metricDelta: { empathy: 0.05, liveliness: 0, voice: -0.03, characterConsistency: 0, emotion: 0 },
      ttftDeltaMs: 0,
      totalLatencyDeltaMs: 0,
      errorRateDelta: 0,
      timeoutRateDelta: 0,
      casesImproved: 2,
      casesRegressed: 2,
      casesTied: 0,
      cases: [
        { fixtureId: "T1", holdout: false, winner: "candidate", baselineComposite: 0.8, candidateComposite: 0.82, compositeDelta: 0.02, metricDelta: { empathy: 0.1, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, baselineTtftMs: 100, candidateTtftMs: 100, baselineTotalMs: 200, candidateTotalMs: 200 },
        { fixtureId: "T2", holdout: false, winner: "candidate", baselineComposite: 0.8, candidateComposite: 0.82, compositeDelta: 0.02, metricDelta: { empathy: 0.1, liveliness: 0, voice: 0, characterConsistency: 0, emotion: 0 }, baselineTtftMs: 100, candidateTtftMs: 100, baselineTotalMs: 200, candidateTotalMs: 200 },
        { fixtureId: "H1", holdout: true, winner: "baseline", baselineComposite: 0.8, candidateComposite: 0.788, compositeDelta: -0.012, metricDelta: { empathy: 0, liveliness: 0, voice: -0.06, characterConsistency: 0, emotion: 0 }, baselineTtftMs: 100, candidateTtftMs: 100, baselineTotalMs: 200, candidateTotalMs: 200 },
        { fixtureId: "H2", holdout: true, winner: "baseline", baselineComposite: 0.8, candidateComposite: 0.788, compositeDelta: -0.012, metricDelta: { empathy: 0, liveliness: 0, voice: -0.06, characterConsistency: 0, emotion: 0 }, baselineTtftMs: 100, candidateTtftMs: 100, baselineTotalMs: 200, candidateTotalMs: 200 },
      ],
    },
  });
  const agg = aggregateHoldoutDeltas(withCases);
  assert.equal(agg.status, "complete");
  assert.equal(agg.actualHoldoutCases, 2);
  assert.ok(Math.abs((agg.compositeDelta ?? 0) - (-0.012)) < 1e-6);
  assert.ok(Math.abs((agg.metricDelta.voice ?? 0) - (-0.06)) < 1e-6);
});
