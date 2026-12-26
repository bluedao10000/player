import { createHash } from "node:crypto";
import { z } from "zod";
import { OpsError } from "../db/validation";
import {
  EVOLUTION_STOP_REASONS,
  validateEvolutionConsistency,
  type EvolutionStopReason,
} from "./evolution";

export const HARNESS_ARTIFACT_SCHEMA_VERSION = "folio-harness-artifact/v1";
export const harnessTaskFamilies = ["role-dialogue", "story-qa"] as const;
export type HarnessTaskFamily = (typeof harnessTaskFamilies)[number];

export const releaseStates = ["baseline", "canary", "active", "rolled_back"] as const;
export type ReleaseState = (typeof releaseStates)[number];

export const releaseAuditActions = ["import", "promote", "rollback", "auto_rollback", "update_thresholds"] as const;
export type ReleaseAuditAction = (typeof releaseAuditActions)[number];

const nonEmpty = (max: number) => z.string().trim().min(1).max(max).refine((v) => !v.includes("\0"));
const hex64 = z.string().trim().regex(/^[0-9a-fA-F]{64}$/).transform((v) => v.toLowerCase());
const finiteNum = z.number().finite();
const metricMap = z.record(z.string().min(1).max(64), finiteNum);

const latencyStatsSchema = z.object({
  samples: z.number().int().min(0),
  avgMs: finiteNum.min(0),
  p50Ms: finiteNum.min(0),
  p95Ms: finiteNum.min(0),
  maxMs: z.number().int().min(0),
});

const sideLatencySchema = z.object({
  ttft: latencyStatsSchema,
  total: latencyStatsSchema,
});

const sideSummarySchema = z.object({
  candidateId: nonEmpty(200),
  total: z.number().int().min(0),
  completed: z.number().int().min(0),
  errors: z.number().int().min(0),
  timeouts: z.number().int().min(0),
  holdoutTotal: z.number().int().min(0),
  holdoutErrors: z.number().int().min(0),
  errorRate: finiteNum.min(0).max(1),
  timeoutRate: finiteNum.min(0).max(1),
  metrics: metricMap.optional(),
  compositeScore: finiteNum,
  latency: sideLatencySchema,
});

const pairwiseCaseSchema = z.object({
  fixtureId: nonEmpty(160),
  holdout: z.boolean(),
  winner: z.enum(["candidate", "baseline", "tie"]),
  baselineError: z.string().max(2000).optional(),
  candidateError: z.string().max(2000).optional(),
  baselineComposite: finiteNum,
  candidateComposite: finiteNum,
  compositeDelta: finiteNum,
  metricDelta: metricMap.optional(),
  baselineTtftMs: z.number().int().min(0),
  candidateTtftMs: z.number().int().min(0),
  baselineTotalMs: z.number().int().min(0),
  candidateTotalMs: z.number().int().min(0),
});

const pairwiseSummarySchema = z.object({
  winner: z.enum(["candidate", "baseline", "tie"]),
  compositeDelta: finiteNum,
  metricDelta: metricMap.optional(),
  ttftDeltaMs: finiteNum,
  totalLatencyDeltaMs: finiteNum,
  errorRateDelta: finiteNum,
  timeoutRateDelta: finiteNum,
  casesImproved: z.number().int().min(0),
  casesRegressed: z.number().int().min(0),
  casesTied: z.number().int().min(0),
  cases: z.array(pairwiseCaseSchema).max(500).optional(),
});

const candidateConfigSchema = z.object({
  promptVersion: nonEmpty(200),
  strategy: nonEmpty(200),
  model: z.string().trim().max(200).optional(),
  parameters: z.record(z.string().min(1).max(120), z.string().max(4000)).optional(),
});

const qualityGateSchema = z.object({
  status: z.enum(["PASS", "FAIL"]),
  reasons: z.array(z.string().max(500)).max(64).optional(),
  checks: z.record(z.string().min(1).max(120), z.boolean()),
});

const traceCaseDigestSchema = z.object({
  side: z.enum(["baseline", "candidate"]),
  fixtureId: nonEmpty(160),
  holdout: z.boolean(),
  runId: nonEmpty(240),
  fixtureHash: nonEmpty(128),
  eventCount: z.number().int().min(0),
  eventKinds: z.array(z.string().max(64)).max(64).optional(),
  ttftMs: z.number().int().min(0),
  totalMs: z.number().int().min(0),
  metrics: metricMap.optional(),
  error: z.string().max(2000).optional(),
});

export const evolutionStopReasons = EVOLUTION_STOP_REASONS;
export type { EvolutionStopReason };

export const evolutionRoundSchema = z.strictObject({
  round: z.number().int().min(1).max(3),
  candidateId: nonEmpty(200),
  parentCandidateId: nonEmpty(200).optional(),
  focus: nonEmpty(64),
  delta: metricMap,
  blockers: z.array(nonEmpty(64)).min(1).max(32).optional(),
});

export type EvolutionRound = z.infer<typeof evolutionRoundSchema>;

export const traceEvolutionSchema = z.strictObject({
  maxRounds: z.number().int().min(1).max(3),
  stopReason: z.enum(EVOLUTION_STOP_REASONS),
  rounds: z.array(evolutionRoundSchema).min(1).max(3),
});

export type TraceEvolution = z.infer<typeof traceEvolutionSchema>;

export const evalArtifactSchema = z.object({
  schemaVersion: z.literal(HARNESS_ARTIFACT_SCHEMA_VERSION),
  runId: nonEmpty(200),
  createdAt: z.iso.datetime({ offset: true }),
  taskFamily: z.enum(harnessTaskFamilies),
  source: nonEmpty(64),
  manifestId: nonEmpty(200),
  manifestHash: hex64,
  fixtureSetId: nonEmpty(200),
  trainingHash: hex64,
  selectedCandidateId: nonEmpty(200),
  baselineCandidateId: nonEmpty(200),
  candidateConfig: candidateConfigSchema,
  qualityGate: qualityGateSchema,
  stagingStatus: z.enum(["PASS", "FAIL"]),
  stagingReasons: z.array(z.string().max(500)).max(64).optional(),
  baselineSummary: sideSummarySchema,
  candidateSummary: sideSummarySchema,
  pairwise: pairwiseSummarySchema,
  metrics: z.object({
    baseline: metricMap.optional(),
    candidate: metricMap.optional(),
    delta: metricMap.optional(),
    baselineComposite: finiteNum,
    candidateComposite: finiteNum,
    compositeDelta: finiteNum,
  }),
  latency: z.object({
    baseline: sideLatencySchema,
    candidate: sideLatencySchema,
  }),
  traceSummary: z.object({
    traceSchemaVersion: nonEmpty(64),
    totalTraces: z.number().int().min(0),
    errorTraces: z.number().int().min(0),
    holdoutTraces: z.number().int().min(0),
    cases: z.array(traceCaseDigestSchema).max(1000).optional(),
    evolution: traceEvolutionSchema.optional(),
  }),
  artifactSha256: hex64,
});

export type EvalArtifact = z.infer<typeof evalArtifactSchema>;

export const releaseThresholdsSchema = z.strictObject({
  maxErrorRate: finiteNum.min(0).max(1),
  maxTimeoutRate: finiteNum.min(0).max(1),
  maxQualityRegression: finiteNum.min(0).max(1),
});

export type ReleaseThresholds = z.infer<typeof releaseThresholdsSchema>;

// Bind traffic and thresholds to the prior immutable run. A missing or
// inconsistent snapshot must never make a candidate eligible for more traffic.
export const previousRolloutSchema = z.strictObject({
  runId: nonEmpty(200),
  state: z.enum(["canary", "active"]),
  canaryPercent: z.number().int().min(1).max(100),
  thresholds: releaseThresholdsSchema,
}).refine(r => (r.state === "active") === (r.canaryPercent === 100));

export type PreviousRollout = z.infer<typeof previousRolloutSchema>;

export const promoteRequestSchema = z.strictObject({
  taskFamily: z.enum(harnessTaskFamilies),
  runId: nonEmpty(200),
  canaryPercent: z.number().int().min(1).max(100),
  reason: nonEmpty(500),
  expectedVersion: z.number().int().min(1).optional(),
  thresholds: releaseThresholdsSchema.optional(),
});

export type PromoteRequest = z.infer<typeof promoteRequestSchema>;

export const rollbackRequestSchema = z.strictObject({
  taskFamily: z.enum(harnessTaskFamilies),
  reason: nonEmpty(500),
  expectedVersion: z.number().int().min(1).optional(),
});

export type RollbackRequest = z.infer<typeof rollbackRequestSchema>;

export const autoRollbackRequestSchema = z.strictObject({
  taskFamily: z.enum(harnessTaskFamilies),
  expectedVersion: z.number().int().min(1),
  errorRate: finiteNum.min(0).max(1),
  timeoutRate: finiteNum.min(0).max(1),
  baselineComposite: finiteNum.optional(),
  candidateComposite: finiteNum.optional(),
  qualityRegression: finiteNum.min(-1).max(1).optional(),
  sampleSize: z.number().int().min(1),
  reason: z.string().trim().max(500).optional(),
});

export type AutoRollbackRequest = z.infer<typeof autoRollbackRequestSchema>;

const sensitiveKeyWords = ["apikey", "token", "secret", "password", "authorization", "cookie"] as const;
const secretValuePatterns = [
  /bearer\s+[A-Za-z0-9._~+/=-]+/i,
  /(?:api[_-]?key|token|secret|password|authorization|cookie)\s*["']?\s*[:=]\s*["']?[^"'\s,;}]+/i,
  /\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/i,
];

export function isSensitiveParamKey(key: string): boolean {
  const collapsed = key.toLowerCase().trim().replace(/[_\-.\s]+/g, "");
  return sensitiveKeyWords.some((w) => collapsed.includes(w));
}

/**
 * Deterministic canonical JSON matching Go's CanonicalJSON() byte-for-byte:
 * compact JSON with recursively sorted object keys and unescaped HTML characters.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item === undefined ? null : item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

export function computeArtifactSha256(rawObject: Record<string, unknown>): string {
  const withoutHash: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawObject)) {
    if (k !== "artifactSha256" && v !== undefined) {
      withoutHash[k] = v;
    }
  }
  return createHash("sha256").update(canonicalJson(withoutHash), "utf8").digest("hex");
}

export function parseAndVerifyArtifact(raw: unknown): EvalArtifact {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new OpsError(400, "评测 Artifact 必须是 JSON 对象");
  }
  const parsed = evalArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OpsError(400, "评测 Artifact 格式无效: " + parsed.error.issues[0]?.message);
  }
  const artifact = parsed.data;
  const params = artifact.candidateConfig.parameters ?? {};
  for (const key of Object.keys(params)) {
    if (isSensitiveParamKey(key)) {
      throw new OpsError(400, `候选配置包含敏感参数键: ${key}`);
    }
  }
  const serialized = JSON.stringify(raw);
  for (const pattern of secretValuePatterns) {
    if (pattern.test(serialized)) {
      throw new OpsError(400, "评测 Artifact 包含未脱敏的敏感凭据，拒绝导入");
    }
  }
  const expectedSha = computeArtifactSha256(raw as Record<string, unknown>);
  if (expectedSha !== artifact.artifactSha256.toLowerCase()) {
    throw new OpsError(400, "评测 Artifact artifactSha256 校验失败，可能已被篡改");
  }
  const evoErrors = validateEvolutionConsistency(artifact);
  if (evoErrors.length > 0) {
    throw new OpsError(400, "演进 Artifact 校验失败: " + evoErrors[0]);
  }
  return artifact;
}
