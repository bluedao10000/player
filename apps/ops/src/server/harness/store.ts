import type { PoolClient } from "pg";
import { roleHoldoutBlock } from "./evolution";
import { inTransaction, pool, requireDatabase } from "../db/postgres";
import { OpsError, parseOps } from "../db/validation";
import {
  DEFAULT_RELEASE_THRESHOLDS,
  evaluateAutoRollback,
  planPromote,
  planRollback,
  type AutoRollbackEvaluation,
  type ReleasePointer,
} from "./release";
import {
  autoRollbackRequestSchema,
  harnessTaskFamilies,
  parseAndVerifyArtifact,
  promoteRequestSchema,
  releaseThresholdsSchema,
  rollbackRequestSchema,
  type EvalArtifact,
  type HarnessTaskFamily,
  type ReleaseAuditAction,
  type ReleaseState,
  type ReleaseThresholds,
} from "./schema";

export interface StoredEvalRun {
  runId: string;
  schemaVersion: string;
  taskFamily: HarnessTaskFamily;
  source: string;
  manifestId: string;
  manifestHash: string;
  fixtureSetId: string;
  trainingHash: string;
  baselineCandidateId: string;
  selectedCandidateId: string;
  candidateConfig: EvalArtifact["candidateConfig"];
  qualityGateStatus: "PASS" | "FAIL";
  qualityGate: EvalArtifact["qualityGate"];
  stagingStatus: "PASS" | "FAIL";
  stagingReasons: string[];
  baselineSummary: EvalArtifact["baselineSummary"];
  candidateSummary: EvalArtifact["candidateSummary"];
  pairwise: EvalArtifact["pairwise"];
  metrics: EvalArtifact["metrics"];
  latency: EvalArtifact["latency"];
  traceSummary: EvalArtifact["traceSummary"];
  artifactSha256: string;
  createdAt: string;
  importedAt: string;
  importedBy: string;
}

export interface ReleaseAuditEntry {
  id: number;
  taskFamily: HarnessTaskFamily;
  action: ReleaseAuditAction;
  fromState: ReleaseState | null;
  toState: ReleaseState;
  fromCandidateId: string | null;
  toCandidateId: string;
  fromCanaryPercent: number | null;
  toCanaryPercent: number;
  runId: string | null;
  artifactSha256: string | null;
  actor: string;
  reason: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface HarnessFamilySummary {
  taskFamily: HarnessTaskFamily;
  totalRuns: number;
  passedRuns: number;
  latestRun: StoredEvalRun | null;
  activeHoldoutBlock?: string;
  pointer: ReleasePointer;
  recentAudit: ReleaseAuditEntry[];
}

export interface HarnessSummary {
  families: Record<HarnessTaskFamily, HarnessFamilySummary>;
  recentRuns: StoredEvalRun[];
  recentAudit: ReleaseAuditEntry[];
}

function asIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function parseThresholds(raw: unknown): ReleaseThresholds {
  const parsed = releaseThresholdsSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...DEFAULT_RELEASE_THRESHOLDS };
}

function mapRunRow(row: Record<string, unknown>): StoredEvalRun {
  return {
    runId: String(row.run_id),
    schemaVersion: String(row.schema_version),
    taskFamily: row.task_family as HarnessTaskFamily,
    source: String(row.source),
    manifestId: String(row.manifest_id),
    manifestHash: String(row.manifest_hash),
    fixtureSetId: String(row.fixture_set_id),
    trainingHash: String(row.training_hash),
    baselineCandidateId: String(row.baseline_candidate_id),
    selectedCandidateId: String(row.selected_candidate_id),
    candidateConfig: row.candidate_config as EvalArtifact["candidateConfig"],
    qualityGateStatus: row.quality_gate_status as "PASS" | "FAIL",
    qualityGate: row.quality_gate as EvalArtifact["qualityGate"],
    stagingStatus: row.staging_status as "PASS" | "FAIL",
    stagingReasons: Array.isArray(row.staging_reasons) ? (row.staging_reasons as string[]) : [],
    baselineSummary: row.baseline_summary as EvalArtifact["baselineSummary"],
    candidateSummary: row.candidate_summary as EvalArtifact["candidateSummary"],
    pairwise: row.pairwise as EvalArtifact["pairwise"],
    metrics: row.metrics as EvalArtifact["metrics"],
    latency: row.latency as EvalArtifact["latency"],
    traceSummary: row.trace_summary as EvalArtifact["traceSummary"],
    artifactSha256: String(row.artifact_sha256),
    createdAt: asIso(row.created_at),
    importedAt: asIso(row.imported_at),
    importedBy: String(row.imported_by),
  };
}

function mapPointerRow(row: Record<string, unknown>): ReleasePointer {
  return {
    taskFamily: row.task_family as HarnessTaskFamily,
    state: row.state as ReleaseState,
    canaryPercent: Number(row.canary_percent),
    activeCandidateId: String(row.active_candidate_id),
    activeRunId: row.active_run_id ? String(row.active_run_id) : null,
    activeArtifactSha256: row.active_artifact_sha256 ? String(row.active_artifact_sha256) : null,
    previousCandidateId: String(row.previous_candidate_id),
    previousRunId: row.previous_run_id ? String(row.previous_run_id) : null,
    previousArtifactSha256: row.previous_artifact_sha256 ? String(row.previous_artifact_sha256) : null,
    thresholds: parseThresholds(row.thresholds),
    version: Number(row.version),
    updatedAt: asIso(row.updated_at),
    updatedBy: String(row.updated_by),
    lastReason: String(row.last_reason),
  };
}

function mapAuditRow(row: Record<string, unknown>): ReleaseAuditEntry {
  return {
    id: Number(row.id),
    taskFamily: row.task_family as HarnessTaskFamily,
    action: row.action as ReleaseAuditAction,
    fromState: row.from_state ? (row.from_state as ReleaseState) : null,
    toState: row.to_state as ReleaseState,
    fromCandidateId: row.from_candidate_id ? String(row.from_candidate_id) : null,
    toCandidateId: String(row.to_candidate_id),
    fromCanaryPercent: row.from_canary_percent === null || row.from_canary_percent === undefined ? null : Number(row.from_canary_percent),
    toCanaryPercent: Number(row.to_canary_percent),
    runId: row.run_id ? String(row.run_id) : null,
    artifactSha256: row.artifact_sha256 ? String(row.artifact_sha256) : null,
    actor: String(row.actor),
    reason: String(row.reason),
    details: (row.details && typeof row.details === "object" ? row.details : {}) as Record<string, unknown>,
    createdAt: asIso(row.created_at),
  };
}

async function lockPointer(db: PoolClient, taskFamily: HarnessTaskFamily): Promise<ReleasePointer> {
  await db.query(
    "INSERT INTO harness.release_pointers (task_family) VALUES ($1) ON CONFLICT (task_family) DO NOTHING",
    [taskFamily],
  );
  const { rows } = await db.query(
    "SELECT * FROM harness.release_pointers WHERE task_family = $1 FOR UPDATE",
    [taskFamily],
  );
  if (!rows[0]) throw new OpsError(500, "无法初始化灰度指针");
  return mapPointerRow(rows[0] as Record<string, unknown>);
}

async function appendAudit(
  db: PoolClient,
  entry: {
    taskFamily: HarnessTaskFamily;
    action: ReleaseAuditAction;
    fromState: ReleaseState | null;
    toState: ReleaseState;
    fromCandidateId: string | null;
    toCandidateId: string;
    fromCanaryPercent: number | null;
    toCanaryPercent: number;
    runId: string | null;
    artifactSha256: string | null;
    actor: string;
    reason: string;
    details?: Record<string, unknown>;
  },
): Promise<ReleaseAuditEntry> {
  const { rows } = await db.query(
    `INSERT INTO harness.release_audit (
      task_family, action, from_state, to_state, from_candidate_id, to_candidate_id,
      from_canary_percent, to_canary_percent, run_id, artifact_sha256, actor, reason, details
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
    RETURNING *`,
    [
      entry.taskFamily,
      entry.action,
      entry.fromState,
      entry.toState,
      entry.fromCandidateId,
      entry.toCandidateId,
      entry.fromCanaryPercent,
      entry.toCanaryPercent,
      entry.runId,
      entry.artifactSha256,
      entry.actor,
      entry.reason,
      JSON.stringify(entry.details ?? {}),
    ],
  );
  return mapAuditRow(rows[0] as Record<string, unknown>);
}

export async function importArtifact(raw: unknown, actor = "operator"): Promise<{ run: StoredEvalRun; created: boolean }> {
  const artifact = parseAndVerifyArtifact(raw);
  const safeActor = actor.trim().slice(0, 160) || "operator";

  return inTransaction(async (db) => {
    const existing = await db.query("SELECT * FROM harness.eval_runs WHERE run_id = $1", [artifact.runId]);
    if (existing.rows[0]) {
      const current = mapRunRow(existing.rows[0] as Record<string, unknown>);
      if (current.artifactSha256 !== artifact.artifactSha256) {
        throw new OpsError(409, `runId ${artifact.runId} 已存在且 artifactSha256 不同，禁止覆盖不可变评测记录`);
      }
      return { run: current, created: false };
    }

    const dupSha = await db.query("SELECT run_id FROM harness.eval_runs WHERE artifact_sha256 = $1", [artifact.artifactSha256]);
    if (dupSha.rows[0]) {
      throw new OpsError(409, `artifactSha256 已被 runId ${String(dupSha.rows[0].run_id)} 使用`);
    }

    const inserted = await db.query(
      `INSERT INTO harness.eval_runs (
        run_id, schema_version, task_family, source, manifest_id, manifest_hash,
        fixture_set_id, training_hash, baseline_candidate_id, selected_candidate_id,
        candidate_config, quality_gate_status, quality_gate, staging_status, staging_reasons,
        baseline_summary, candidate_summary, pairwise, metrics, latency, trace_summary,
        artifact, artifact_sha256, created_at, imported_by
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
        $11::jsonb,$12,$13::jsonb,$14,$15::jsonb,
        $16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21::jsonb,
        $22::jsonb,$23,$24::timestamptz,$25
      ) RETURNING *`,
      [
        artifact.runId,
        artifact.schemaVersion,
        artifact.taskFamily,
        artifact.source,
        artifact.manifestId,
        artifact.manifestHash,
        artifact.fixtureSetId,
        artifact.trainingHash,
        artifact.baselineCandidateId,
        artifact.selectedCandidateId,
        JSON.stringify(artifact.candidateConfig),
        artifact.qualityGate.status,
        JSON.stringify(artifact.qualityGate),
        artifact.stagingStatus,
        JSON.stringify(artifact.stagingReasons ?? []),
        JSON.stringify(artifact.baselineSummary),
        JSON.stringify(artifact.candidateSummary),
        JSON.stringify(artifact.pairwise),
        JSON.stringify(artifact.metrics),
        JSON.stringify(artifact.latency),
        JSON.stringify(artifact.traceSummary),
        JSON.stringify(raw),
        artifact.artifactSha256,
        artifact.createdAt,
        safeActor,
      ],
    );
    const run = mapRunRow(inserted.rows[0] as Record<string, unknown>);
    const pointer = await lockPointer(db, artifact.taskFamily);
    await appendAudit(db, {
      taskFamily: artifact.taskFamily,
      action: "import",
      fromState: pointer.state,
      toState: pointer.state,
      fromCandidateId: pointer.activeCandidateId,
      toCandidateId: pointer.activeCandidateId,
      fromCanaryPercent: pointer.canaryPercent,
      toCanaryPercent: pointer.canaryPercent,
      runId: run.runId,
      artifactSha256: run.artifactSha256,
      actor: safeActor,
      reason: `imported ${run.source} artifact (gate=${run.qualityGateStatus}, staging=${run.stagingStatus})`,
      details: {
        selectedCandidateId: run.selectedCandidateId,
        qualityGateStatus: run.qualityGateStatus,
        stagingStatus: run.stagingStatus,
        ...(run.traceSummary.evolution
          ? {
              evolutionRounds: run.traceSummary.evolution.rounds.length,
              evolutionMaxRounds: run.traceSummary.evolution.maxRounds,
              evolutionStopReason: run.traceSummary.evolution.stopReason,
            }
          : {}),
      },
    });
    return { run, created: true };
  });
}

export async function listRuns(filters: { taskFamily?: HarnessTaskFamily; limit?: number } = {}): Promise<StoredEvalRun[]> {
  requireDatabase();
  const limit = Math.max(1, Math.min(filters.limit ?? 50, 200));
  const query = filters.taskFamily
    ? pool.query(
        "SELECT * FROM harness.eval_runs WHERE task_family = $1 ORDER BY created_at DESC, imported_at DESC LIMIT $2",
        [filters.taskFamily, limit],
      )
    : pool.query(
        "SELECT * FROM harness.eval_runs ORDER BY created_at DESC, imported_at DESC LIMIT $1",
        [limit],
      );
  const { rows } = await query;
  return rows.map((row) => mapRunRow(row as Record<string, unknown>));
}

export async function getRun(runId: string): Promise<StoredEvalRun | null> {
  requireDatabase();
  const trimmed = runId.trim();
  if (!trimmed) return null;
  const { rows } = await pool.query("SELECT * FROM harness.eval_runs WHERE run_id = $1", [trimmed]);
  return rows[0] ? mapRunRow(rows[0] as Record<string, unknown>) : null;
}

export async function getReleaseStatus(taskFamily?: HarnessTaskFamily): Promise<{
  pointers: ReleasePointer[];
  audit: ReleaseAuditEntry[];
}> {
  requireDatabase();
  const pointersQuery = taskFamily
    ? pool.query("SELECT * FROM harness.release_pointers WHERE task_family = $1 ORDER BY task_family", [taskFamily])
    : pool.query("SELECT * FROM harness.release_pointers ORDER BY task_family");
  const auditQuery = taskFamily
    ? pool.query("SELECT * FROM harness.release_audit WHERE task_family = $1 ORDER BY created_at DESC, id DESC LIMIT 50", [taskFamily])
    : pool.query("SELECT * FROM harness.release_audit ORDER BY created_at DESC, id DESC LIMIT 50");
  const [pRes, aRes] = await Promise.all([pointersQuery, auditQuery]);
  return {
    pointers: pRes.rows.map((r) => mapPointerRow(r as Record<string, unknown>)),
    audit: aRes.rows.map((r) => mapAuditRow(r as Record<string, unknown>)),
  };
}

export async function getSummary(): Promise<HarnessSummary> {
  requireDatabase();
  const [runs, status, countsRes] = await Promise.all([
    listRuns({ limit: 40 }),
    getReleaseStatus(),
    pool.query(
      `SELECT task_family,
              count(*)::int AS total_runs,
              count(*) FILTER (WHERE quality_gate_status = 'PASS' AND staging_status = 'PASS')::int AS passed_runs
       FROM harness.eval_runs
       GROUP BY task_family`,
    ),
  ]);

  const counts = new Map<string, { total: number; passed: number }>();
  for (const row of countsRes.rows as Record<string, unknown>[]) {
    counts.set(String(row.task_family), {
      total: Number(row.total_runs),
      passed: Number(row.passed_runs),
    });
  }

  const pointerByFamily = new Map<HarnessTaskFamily, ReleasePointer>(
    status.pointers.map((p) => [p.taskFamily, p]),
  );

  const families = {} as Record<HarnessTaskFamily, HarnessFamilySummary>;
  for (const family of harnessTaskFamilies) {
    const familyRuns = runs.filter((r) => r.taskFamily === family);
    const stat = counts.get(family) ?? { total: 0, passed: 0 };
    const pointer = pointerByFamily.get(family) ?? {
      taskFamily: family,
      state: "baseline",
      canaryPercent: 0,
      activeCandidateId: "baseline",
      activeRunId: null,
      activeArtifactSha256: null,
      previousCandidateId: "baseline",
      previousRunId: null,
      previousArtifactSha256: null,
      thresholds: { ...DEFAULT_RELEASE_THRESHOLDS },
      version: 1,
      updatedAt: new Date(0).toISOString(),
      updatedBy: "system",
      lastReason: "initial baseline pointer",
    };
    // A rollback can restore an old run outside the most recent 40.
    // The controller validates this exact run when refreshing the reader.
    let activeHoldoutBlock: string | undefined;
    if (family === "role-dialogue" && pointer.activeRunId && pointer.canaryPercent > 0) {
      const active = familyRuns.find((r) => r.runId === pointer.activeRunId) ?? await getRun(pointer.activeRunId);
      if (active) activeHoldoutBlock = roleHoldoutBlock(active);
    }
    families[family] = {
      taskFamily: family,
      activeHoldoutBlock,
      totalRuns: stat.total,
      passedRuns: stat.passed,
      latestRun: familyRuns[0] ?? null,
      pointer,
      recentAudit: status.audit.filter((a) => a.taskFamily === family).slice(0, 10),
    };
  }

  return {
    families,
    recentRuns: runs,
    recentAudit: status.audit.slice(0, 20),
  };
}

export async function promoteRelease(
  raw: unknown,
  actor = "operator",
): Promise<{ pointer: ReleasePointer; audit: ReleaseAuditEntry }> {
  const input = parseOps(promoteRequestSchema, raw);
  const safeActor = actor.trim().slice(0, 160) || "operator";

  return inTransaction(async (db) => {
    const pointer = await lockPointer(db, input.taskFamily);
    if (input.expectedVersion !== undefined && pointer.version !== input.expectedVersion) {
      throw new OpsError(409, "灰度指针版本已变化，请刷新后重试");
    }
    const runRes = await db.query("SELECT * FROM harness.eval_runs WHERE run_id = $1", [input.runId]);
    if (!runRes.rows[0]) {
      throw new OpsError(404, `找不到评测记录 ${input.runId}`);
    }
    const run = mapRunRow(runRes.rows[0] as Record<string, unknown>);
    const planned = planPromote(pointer, run, input);

    const updated = await db.query(
      `UPDATE harness.release_pointers
       SET state = $2,
           canary_percent = $3,
           active_candidate_id = $4,
           active_run_id = $5,
           active_artifact_sha256 = $6,
           previous_candidate_id = $7,
           previous_run_id = $8,
           previous_artifact_sha256 = $9,
           thresholds = $10::jsonb,
           version = version + 1,
           updated_at = now(),
           updated_by = $11,
           last_reason = $12
       WHERE task_family = $1
       RETURNING *`,
      [
        input.taskFamily,
        planned.state,
        planned.canaryPercent,
        planned.activeCandidateId,
        planned.activeRunId,
        planned.activeArtifactSha256,
        planned.previousCandidateId,
        planned.previousRunId,
        planned.previousArtifactSha256,
        JSON.stringify(planned.thresholds),
        safeActor,
        input.reason,
      ],
    );
    const nextPointer = mapPointerRow(updated.rows[0] as Record<string, unknown>);
    const audit = await appendAudit(db, {
      taskFamily: input.taskFamily,
      action: "promote",
      fromState: pointer.state,
      toState: nextPointer.state,
      fromCandidateId: pointer.activeCandidateId,
      toCandidateId: nextPointer.activeCandidateId,
      fromCanaryPercent: pointer.canaryPercent,
      toCanaryPercent: nextPointer.canaryPercent,
      runId: run.runId,
      artifactSha256: run.artifactSha256,
      actor: safeActor,
      reason: input.reason,
      details: {
        previousCandidateId: nextPointer.previousCandidateId,
        previousRunId: nextPointer.previousRunId,
      },
    });
    return { pointer: nextPointer, audit };
  });
}

export async function rollbackRelease(
  raw: unknown,
  actor = "operator",
): Promise<{ pointer: ReleasePointer; audit: ReleaseAuditEntry }> {
  const input = parseOps(rollbackRequestSchema, raw);
  const safeActor = actor.trim().slice(0, 160) || "operator";

  return inTransaction(async (db) => {
    const pointer = await lockPointer(db, input.taskFamily);
    if (input.expectedVersion !== undefined && pointer.version !== input.expectedVersion) {
      throw new OpsError(409, "灰度指针版本已变化，请刷新后重试");
    }
    const planned = planRollback(pointer);
    const updated = await db.query(
      `UPDATE harness.release_pointers
       SET state = $2,
           canary_percent = $3,
           active_candidate_id = $4,
           active_run_id = $5,
           active_artifact_sha256 = $6,
           previous_candidate_id = $7,
           previous_run_id = $8,
           previous_artifact_sha256 = $9,
           version = version + 1,
           updated_at = now(),
           updated_by = $10,
           last_reason = $11
       WHERE task_family = $1
       RETURNING *`,
      [
        input.taskFamily,
        planned.state,
        planned.canaryPercent,
        planned.activeCandidateId,
        planned.activeRunId,
        planned.activeArtifactSha256,
        planned.previousCandidateId,
        planned.previousRunId,
        planned.previousArtifactSha256,
        safeActor,
        input.reason,
      ],
    );
    const nextPointer = mapPointerRow(updated.rows[0] as Record<string, unknown>);
    const audit = await appendAudit(db, {
      taskFamily: input.taskFamily,
      action: "rollback",
      fromState: pointer.state,
      toState: nextPointer.state,
      fromCandidateId: pointer.activeCandidateId,
      toCandidateId: nextPointer.activeCandidateId,
      fromCanaryPercent: pointer.canaryPercent,
      toCanaryPercent: nextPointer.canaryPercent,
      runId: pointer.activeRunId,
      artifactSha256: pointer.activeArtifactSha256,
      actor: safeActor,
      reason: input.reason,
      details: {
        restoredRunId: nextPointer.activeRunId,
        restoredCandidateId: nextPointer.activeCandidateId,
      },
    });
    return { pointer: nextPointer, audit };
  });
}

export async function autoRollbackRelease(
  raw: unknown,
  actor = "auto-rollback",
  expectedVersion?: number,
): Promise<{
  rolledBack: boolean;
  evaluation: AutoRollbackEvaluation;
  pointer: ReleasePointer;
  audit?: ReleaseAuditEntry;
}> {
  const input = parseOps(autoRollbackRequestSchema, raw);
  const safeActor = actor.trim().slice(0, 160) || "auto-rollback";

  return inTransaction(async (db) => {
    const pointer = await lockPointer(db, input.taskFamily);
    // Observations collected before a concurrent operator change are stale.
    if (expectedVersion !== undefined && pointer.version !== expectedVersion) {
      throw new OpsError(409, "灰度指针已变化，丢弃旧版本观测");
    }
    const evaluation = evaluateAutoRollback(pointer, input);
    if (!evaluation.shouldRollback) {
      return { rolledBack: false, evaluation, pointer };
    }
    const planned = planRollback(pointer);
    const reason = [input.reason, evaluation.reasons.join("; ")].filter(Boolean).join(" | ");
    const updated = await db.query(
      `UPDATE harness.release_pointers
       SET state = $2,
           canary_percent = $3,
           active_candidate_id = $4,
           active_run_id = $5,
           active_artifact_sha256 = $6,
           previous_candidate_id = $7,
           previous_run_id = $8,
           previous_artifact_sha256 = $9,
           version = version + 1,
           updated_at = now(),
           updated_by = $10,
           last_reason = $11
       WHERE task_family = $1
       RETURNING *`,
      [
        input.taskFamily,
        planned.state,
        planned.canaryPercent,
        planned.activeCandidateId,
        planned.activeRunId,
        planned.activeArtifactSha256,
        planned.previousCandidateId,
        planned.previousRunId,
        planned.previousArtifactSha256,
        safeActor,
        reason,
      ],
    );
    const nextPointer = mapPointerRow(updated.rows[0] as Record<string, unknown>);
    const audit = await appendAudit(db, {
      taskFamily: input.taskFamily,
      action: "auto_rollback",
      fromState: pointer.state,
      toState: nextPointer.state,
      fromCandidateId: pointer.activeCandidateId,
      toCandidateId: nextPointer.activeCandidateId,
      fromCanaryPercent: pointer.canaryPercent,
      toCanaryPercent: nextPointer.canaryPercent,
      runId: pointer.activeRunId,
      artifactSha256: pointer.activeArtifactSha256,
      actor: safeActor,
      reason,
      details: {
        telemetry: {
          errorRate: input.errorRate,
          timeoutRate: input.timeoutRate,
          baselineComposite: input.baselineComposite,
          candidateComposite: input.candidateComposite,
          qualityRegression: input.qualityRegression,
          sampleSize: input.sampleSize,
        },
        breachedThresholds: evaluation.reasons,
        restoredCandidateId: nextPointer.activeCandidateId,
        restoredRunId: nextPointer.activeRunId,
      },
    });
    return { rolledBack: true, evaluation, pointer: nextPointer, audit };
  });
}
