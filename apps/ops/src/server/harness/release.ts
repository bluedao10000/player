import { OpsError } from "../db/validation";
import { evaluatePromotionEligibility, type PromotionCheckInput } from "./evolution";
import type {
  AutoRollbackRequest,
  EvalArtifact,
  HarnessTaskFamily,
  PreviousRollout,
  PromoteRequest,
  ReleaseState,
  ReleaseThresholds,
} from "./schema";

export const DEFAULT_RELEASE_THRESHOLDS: ReleaseThresholds = {
  maxErrorRate: 0.05,
  maxTimeoutRate: 0.05,
  maxQualityRegression: 0.03,
};

export interface ReleasePointer extends PlannedPointerUpdate {
  taskFamily: HarnessTaskFamily;
  version: number;
  updatedAt: string;
  updatedBy: string;
  lastReason: string;
}

export interface PromotionEligibility {
  allowed: boolean;
  reasons: string[];
}

export function canPromoteArtifact(artifact: PromotionCheckInput): PromotionEligibility {
  return evaluatePromotionEligibility(artifact);
}

export interface PlannedPointerUpdate {
  state: ReleaseState;
  canaryPercent: number;
  activeCandidateId: string;
  activeRunId: string | null;
  activeArtifactSha256: string | null;
  previousCandidateId: string;
  previousRunId: string | null;
  previousArtifactSha256: string | null;
  previousRollout: PreviousRollout | null;
  thresholds: ReleaseThresholds;
}

export function planPromote(
  current: ReleasePointer,
  artifact: Pick<
    EvalArtifact,
    | "taskFamily"
    | "runId"
    | "selectedCandidateId"
    | "baselineCandidateId"
    | "artifactSha256"
    | "source"
    | "qualityGate"
    | "stagingStatus"
    | "baselineSummary"
    | "candidateSummary"
    | "metrics"
    | "traceSummary"
  >,
  input: Pick<PromoteRequest, "canaryPercent" | "thresholds">,
): PlannedPointerUpdate {
  if (artifact.taskFamily !== current.taskFamily) {
    throw new OpsError(400, "Artifact 任务类型与目标灰度指针不匹配");
  }
  const eligibility = canPromoteArtifact(artifact);
  if (!eligibility.allowed) {
    throw new OpsError(422, "仅允许同时通过 qualityGate 与 staging 的真实 staging Artifact 进入灰度: " + eligibility.reasons.join("; "));
  }
  const switchingCandidate =
    current.activeCandidateId !== artifact.selectedCandidateId ||
    current.activeRunId !== artifact.runId;

  let previousRollout = current.previousRollout;
  if (switchingCandidate) {
    previousRollout = current.activeRunId && (current.state === "canary" || current.state === "active")
      ? {
          runId: current.activeRunId,
          state: current.state,
          canaryPercent: current.canaryPercent,
          thresholds: current.thresholds,
        }
      : null;
  }
  const nextState: ReleaseState = input.canaryPercent >= 100 ? "active" : "canary";
  return {
    state: nextState,
    canaryPercent: input.canaryPercent,
    activeCandidateId: artifact.selectedCandidateId,
    activeRunId: artifact.runId,
    activeArtifactSha256: artifact.artifactSha256,
    previousCandidateId: switchingCandidate ? current.activeCandidateId : current.previousCandidateId,
    previousRunId: switchingCandidate ? current.activeRunId : current.previousRunId,
    previousArtifactSha256: switchingCandidate ? current.activeArtifactSha256 : current.previousArtifactSha256,
    previousRollout,
    thresholds: input.thresholds ?? current.thresholds,
  };
}

export function planRollback(current: ReleasePointer): PlannedPointerUpdate {
  const previous = current.previousRollout;
  const restore = previous != null && previous.runId === current.previousRunId &&
    current.previousCandidateId !== "baseline" && !!current.previousArtifactSha256;
  // Rollback is an audit action. A restored candidate must remain monitored.
  return {
    state: restore ? previous.state : "rolled_back",
    canaryPercent: restore ? previous.canaryPercent : 0,
    activeCandidateId: restore ? current.previousCandidateId : "baseline",
    activeRunId: restore ? current.previousRunId : null,
    activeArtifactSha256: restore ? current.previousArtifactSha256 : null,
    previousCandidateId: "baseline",
    previousRunId: null,
    previousArtifactSha256: null,
    previousRollout: null,
    thresholds: restore ? previous.thresholds : current.thresholds,
  };
}

export interface AutoRollbackEvaluation {
  shouldRollback: boolean;
  reasons: string[];
}

export function evaluateAutoRollback(
  pointer: Pick<ReleasePointer, "state" | "canaryPercent" | "activeCandidateId" | "thresholds">,
  telemetry: Pick<AutoRollbackRequest, "errorRate" | "timeoutRate" | "baselineComposite" | "candidateComposite" | "qualityRegression">,
): AutoRollbackEvaluation {
  if (pointer.state !== "canary" && pointer.state !== "active") {
    return { shouldRollback: false, reasons: [] };
  }
  if (pointer.activeCandidateId === "baseline" && pointer.canaryPercent === 0) {
    return { shouldRollback: false, reasons: [] };
  }

  const reasons: string[] = [];
  if (telemetry.errorRate > pointer.thresholds.maxErrorRate) {
    reasons.push(`errorRate ${telemetry.errorRate.toFixed(4)} > threshold ${pointer.thresholds.maxErrorRate.toFixed(4)}`);
  }
  if (telemetry.timeoutRate > pointer.thresholds.maxTimeoutRate) {
    reasons.push(`timeoutRate ${telemetry.timeoutRate.toFixed(4)} > threshold ${pointer.thresholds.maxTimeoutRate.toFixed(4)}`);
  }
  const regression =
    telemetry.qualityRegression !== undefined
      ? telemetry.qualityRegression
      : telemetry.baselineComposite !== undefined && telemetry.candidateComposite !== undefined
        ? Number((telemetry.baselineComposite - telemetry.candidateComposite).toFixed(6))
        : 0;
  if (regression > pointer.thresholds.maxQualityRegression) {
    reasons.push(`qualityRegression ${regression.toFixed(4)} > threshold ${pointer.thresholds.maxQualityRegression.toFixed(4)}`);
  }

  return {
    shouldRollback: reasons.length > 0,
    reasons,
  };
}
