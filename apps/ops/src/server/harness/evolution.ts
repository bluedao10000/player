export const EVOLUTION_STOP_REASONS = [
  "passed",
  "budget",
  "duplicate",
  "technical",
  "validation",
  "plateau",
] as const;

export type EvolutionStopReason = (typeof EVOLUTION_STOP_REASONS)[number];

export const ROLE_DIALOGUE_METRICS = [
  "empathy",
  "liveliness",
  "voice",
  "characterConsistency",
  "emotion",
] as const;

export const STORY_QA_METRICS = [
  "evidence",
  "citationSafety",
] as const;

export type HarnessFamilyKey = "role-dialogue" | "story-qa";

export const FAMILY_METRICS: Record<HarnessFamilyKey, readonly string[]> = {
  "role-dialogue": ROLE_DIALOGUE_METRICS,
  "story-qa": STORY_QA_METRICS,
};

const REQUIRED_EVOLUTION_BASE_CHECKS = [
  "selected",
  "baselineComplete",
  "candidateEvaluated",
  "holdoutEvaluated",
  "candidateErrors",
  "holdoutErrors",
  "compositeScore",
  "metricScore",
  "requiredMetricsComplete",
  "candidateWins",
  "holdoutNoRegression",
  "holdoutMetricsNoRegression",
  "evolutionPassed",
] as const;

const REQUIRED_ROLE_EVOLUTION_CHECKS = [
  "empathyStrictImprovement",
  "empathyNoRegression",
  "livelinessNoRegression",
  "voiceNoRegression",
  "characterConsistencyNoRegression",
  "emotionNoRegression",
] as const;

const REQUIRED_STORY_EVOLUTION_CHECKS = [
  "evidenceNoRegression",
  "citationSafetyNoRegression",
] as const;

// Go rounds exported metric averages and deltas to 6 decimal places.
const ROUNDING_EPS = 1.5e-6;

export interface EvolutionRoundData {
  round: number;
  candidateId: string;
  parentCandidateId?: string;
  focus: string;
  delta: Record<string, number>;
  blockers?: string[];
}

export interface TraceEvolutionData {
  maxRounds: number;
  stopReason: EvolutionStopReason;
  rounds: EvolutionRoundData[];
}

export interface EvolutionCheckInput {
  taskFamily: HarnessFamilyKey;
  selectedCandidateId: string;
  baselineCandidateId?: string;
  qualityGate: {
    status: "PASS" | "FAIL";
    reasons?: string[];
    checks: Record<string, boolean>;
  };
  traceSummary: {
    evolution?: TraceEvolutionData;
  };
}

export interface PromotionCheckInput extends EvolutionCheckInput {
  fixtureSetId: string;
  pairwise: PairedRun["pairwise"];
  source: string;
  stagingStatus: "PASS" | "FAIL";
  baselineSummary?: {
    candidateId: string;
    total: number;
    completed: number;
    errors: number;
    timeouts: number;
    holdoutTotal: number;
    holdoutErrors: number;
    metrics?: Record<string, number>;
    compositeScore: number;
  };
  candidateSummary?: {
    candidateId: string;
    total: number;
    completed: number;
    errors: number;
    timeouts: number;
    holdoutTotal: number;
    holdoutErrors: number;
    metrics?: Record<string, number>;
    compositeScore: number;
  };
  metrics?: {
    baseline?: Record<string, number>;
    candidate?: Record<string, number>;
    delta?: Record<string, number>;
    baselineComposite: number;
    candidateComposite: number;
    compositeDelta: number;
  };
}

export const METRIC_LABELS: Record<string, string> = {
  empathy: "共情（优先）",
  liveliness: "灵动",
  voice: "角色声线",
  characterConsistency: "角色人设",
  emotion: "情绪",
  evidence: "剧情依据",
  citationSafety: "引用安全",
  compositeScore: "综合分",
};

export const FOCUS_EXPLANATIONS: Record<string, string> = {
  seed: "首轮按默认方案起跑",
  empathy: "优先增强共情，先接住对方情绪与处境",
  liveliness: "提升表达灵动感，减少模板味",
  voice: "贴合角色说话语气与声线",
  characterConsistency: "稳住角色人设与背景一致",
  emotion: "校准情绪表达与分寸感",
  evidence: "补强原作剧情依据",
  citationSafety: "收紧引用安全，防止编造或越界",
};

export const STOP_REASON_LABELS: Record<EvolutionStopReason, { badge: string; detail: string; tone: "green" | "orange" | "red" }> = {
  passed: {
    badge: "训练与复核均通过",
    detail: "训练调优和最终留出复核均已通过，可进入放量评估",
    tone: "green",
  },
  validation: {
    badge: "最终复核未通过",
    detail: "训练阶段已达标，但最终留出复核未过关，不可放量",
    tone: "red",
  },
  budget: {
    badge: "达到轮数上限",
    detail: "已用完最大优化轮数仍未达标，未进入最终复核",
    tone: "orange",
  },
  plateau: {
    badge: "基线已满分",
    detail: "训练基线已达满分，无严格提升空间，未进入最终复核",
    tone: "orange",
  },
  duplicate: {
    badge: "方案重复停止",
    detail: "新生成方案与已有方案重复，提前停止且未进入最终复核",
    tone: "orange",
  },
  technical: {
    badge: "技术故障中断",
    detail: "评测或生成过程发生技术故障，提前停止且不可放量",
    tone: "red",
  },
};

export function getMetricLabel(key: string): string {
  return METRIC_LABELS[key] ?? key;
}

export function explainEvolutionFocus(focus: string): string {
  return FOCUS_EXPLANATIONS[focus] ?? `针对${getMetricLabel(focus)}定向微调`;
}

export function getOrderedFamilyMetrics(
  taskFamily: HarnessFamilyKey,
  values?: Record<string, number>,
): Array<[string, number]> {
  if (!values) return [];
  const allowed = FAMILY_METRICS[taskFamily];
  const entries: Array<[string, number]> = [];
  for (const key of allowed) {
    const val = values[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      entries.push([key, val]);
    }
  }
  return entries;
}

export interface HoldoutAggregate {
  status: "not_run" | "incomplete" | "complete";
  expectedHoldout: number;
  actualHoldoutCases: number;
  compositeDelta?: number;
  metricDelta: Record<string, number>;
}

interface PairedRun {
  taskFamily: HarnessFamilyKey;
  baselineSummary: { holdoutTotal: number; holdoutErrors: number };
  candidateSummary: { holdoutTotal: number; holdoutErrors: number };
  pairwise: {
    cases?: Array<{
      fixtureId: string;
      holdout: boolean;
      compositeDelta: number;
      metricDelta?: Record<string, number>;
      baselineError?: string;
      candidateError?: string;
    }>;
  };
}

type Pair = NonNullable<PairedRun["pairwise"]["cases"]>[number];

function meanPairDeltas(family: HarnessFamilyKey, cases: Pair[]) {
  const means: Record<string, number> = {};
  if (!cases.length) return means;
  for (const dim of FAMILY_METRICS[family]) {
    // Go serializes six decimal places. Sum integer units so a mathematical
    // tie (e.g. 0.1 + 0.2 - 0.3) cannot pass strict empathy improvement.
    let units = 0;
    for (const c of cases) {
      const v = c.metricDelta?.[dim];
      if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1) {
        units = NaN;
        break;
      }
      units += Math.sign(v) * Math.round(Math.abs(v) * 1e6);
    }
    if (Number.isFinite(units)) means[dim] = units / 1e6 / cases.length;
  }
  return means;
}

export function aggregateTrainingDeltas(run: PromotionCheckInput) {
  const base = run.baselineSummary;
  const cand = run.candidateSummary;
  const train = (run.pairwise.cases ?? []).filter((c) => !c.holdout);
  if (!base || !cand || train.length !== base.total - base.holdoutTotal ||
      train.length !== cand.total - cand.holdoutTotal ||
      train.some((c) => c.baselineError || c.candidateError)) return {};
  return meanPairDeltas(run.taskFamily, train);
}

export function aggregateHoldoutDeltas(run: PairedRun): HoldoutAggregate {
  const baseTotal = run.baselineSummary.holdoutTotal;
  const candTotal = run.candidateSummary.holdoutTotal;
  if (baseTotal === 0 && candTotal === 0) {
    return { status: "not_run", expectedHoldout: 0, actualHoldoutCases: 0, metricDelta: {} };
  }

  const expectedHoldout = Math.max(baseTotal, candTotal);
  const holdoutCases = (run.pairwise.cases ?? []).filter((c) => c.holdout);
  const hasCaseErrors =
    run.baselineSummary.holdoutErrors > 0 ||
    run.candidateSummary.holdoutErrors > 0 ||
    holdoutCases.some((c) => Boolean(c.baselineError) || Boolean(c.candidateError));

  if (
    baseTotal !== candTotal ||
    candTotal <= 0 ||
    holdoutCases.length !== candTotal ||
    hasCaseErrors
  ) {
    return {
      status: "incomplete",
      expectedHoldout,
      actualHoldoutCases: holdoutCases.length,
      metricDelta: {},
    };
  }

  let compSum = 0;
  for (const c of holdoutCases) {
    if (!Number.isFinite(c.compositeDelta)) {
      return { status: "incomplete", expectedHoldout, actualHoldoutCases: holdoutCases.length, metricDelta: {} };
    }
    compSum += c.compositeDelta;
  }

  return {
    status: "complete",
    expectedHoldout,
    actualHoldoutCases: holdoutCases.length,
    compositeDelta: compSum / holdoutCases.length,
    metricDelta: meanPairDeltas(run.taskFamily, holdoutCases),
  };
}

export function roleHoldoutBlock(run: PromotionCheckInput): string | undefined {
  if (run.taskFamily !== "role-dialogue") return;
  if (run.fixtureSetId.trim() !== "role-dialogue-v2") {
    if (run.traceSummary.evolution) return "角色演进必须使用 v2 评测集";
    return;
  }
  const base = run.baselineSummary;
  const cand = run.candidateSummary;
  const cases = run.pairwise.cases ?? [];
  const ids = new Set(cases.map((c) => c.fixtureId.trim()));
  if (!base || !cand || base.total !== cand.total || cases.length !== base.total ||
      base.total <= base.holdoutTotal || ids.has("") || ids.size !== cases.length) {
    return "训练与留出配对明细缺失或重复，不可放量";
  }
  const group = aggregateHoldoutDeltas({ ...run, baselineSummary: base, candidateSummary: cand });
  if (group.status !== "complete" || ROLE_DIALOGUE_METRICS.some((dim) => !Number.isFinite(group.metricDelta[dim]))) {
    return "独立留出五维评测不完整，不可放量";
  }
  if (group.metricDelta.empathy <= 0) return "独立留出共情均值未严格提升，不可放量";
  if (ROLE_DIALOGUE_METRICS.some((dim) => group.metricDelta[dim] < 0) ||
      cases.some((c) => c.holdout && (c.compositeDelta < 0 || c.compositeDelta > 1))) {
    return "独立留出维度均值或单例综合分退步，不可放量";
  }
  if (run.qualityGate.checks.independentRoleHoldout !== true) {
    return "缺少通过独立留出门禁的记录，请重新评测";
  }
}

export function summarizePromotionBlock(run: PromotionCheckInput): string {
  const evo = run.traceSummary.evolution;
  if (run.source !== "staging") return "非预发环境评测，不可放量";
  if (run.candidateSummary?.holdoutTotal && (!evo || evo.stopReason === "passed" || evo.stopReason === "validation")) {
    const block = roleHoldoutBlock(run);
    if (block) return block;
  }
  if (evo && evo.stopReason !== "passed") {
    return STOP_REASON_LABELS[evo.stopReason].detail;
  }
  if (run.candidateSummary && run.candidateSummary.holdoutTotal === 0) {
    return "未跑留出复核，不可放量";
  }
  if (run.qualityGate.status !== "PASS" || run.stagingStatus !== "PASS") {
    return "质量或技术门禁未通过，不可放量";
  }
  const check = evaluatePromotionEligibility(run);
  if (check.allowed) return "训练、整体、留出及技术门禁均已通过";
  return "放量校验未通过，请核对训练、整体、留出与技术门禁";
}

export function validateEvolutionConsistency(artifact: EvolutionCheckInput): string[] {
  const evo = artifact.traceSummary.evolution;
  if (!evo) {
    if ("evolutionPassed" in artifact.qualityGate.checks) {
      return ["无 evolution 记录却包含 qualityGate.checks.evolutionPassed"];
    }
    return [];
  }

  const errors: string[] = [];
  const allowedMetrics = new Set(FAMILY_METRICS[artifact.taskFamily]);
  const seenCandidates = new Set<string>();

  if (!Number.isInteger(evo.maxRounds) || evo.maxRounds < 1 || evo.maxRounds > 3) {
    errors.push(`evolution.maxRounds 必须为 1..3 的整数，当前为 ${String(evo.maxRounds)}`);
  }
  if (!Array.isArray(evo.rounds) || evo.rounds.length === 0) {
    errors.push("evolution.rounds 不能为空");
    return errors;
  }
  if (evo.rounds.length > evo.maxRounds) {
    errors.push(`evolution.rounds 数量 (${evo.rounds.length}) 超过 maxRounds 预算 (${evo.maxRounds})`);
  }

  for (let i = 0; i < evo.rounds.length; i++) {
    const r = evo.rounds[i];
    const expectedRound = i + 1;
    if (r.round !== expectedRound) {
      errors.push(`演进轮次顺序错误：期望第 ${expectedRound} 轮，实际为 ${String(r.round)}`);
    }
    if (seenCandidates.has(r.candidateId)) {
      errors.push(`演进轮次出现重复 candidateId: ${r.candidateId}`);
    }
    seenCandidates.add(r.candidateId);
    if (artifact.baselineCandidateId && r.candidateId === artifact.baselineCandidateId) {
      errors.push(`演进第 ${expectedRound} 轮 candidateId 不能与 baselineCandidateId 相同`);
    }

    if (i === 0) {
      if (r.parentCandidateId !== undefined) {
        errors.push("演进首轮必须省略 parentCandidateId");
      }
      if (r.focus !== "seed") {
        errors.push(`演进首轮 focus 必须为 "seed"，实际为 ${JSON.stringify(r.focus)}`);
      }
    } else {
      const prev = evo.rounds[i - 1];
      if (!r.parentCandidateId) {
        errors.push(`演进第 ${expectedRound} 轮缺少 parentCandidateId`);
      } else if (r.parentCandidateId !== prev.candidateId) {
        errors.push(`演进链条断裂：第 ${expectedRound} 轮 parentCandidateId (${r.parentCandidateId}) 与上一轮 candidateId (${prev.candidateId}) 不一致`);
      }
      if (r.focus === "seed") {
        errors.push(`演进第 ${expectedRound} 轮 focus 不能为 "seed"，必须为对应指标英文名`);
      } else if (!allowedMetrics.has(r.focus)) {
        errors.push(`演进第 ${expectedRound} 轮 focus (${r.focus}) 不属于 ${artifact.taskFamily} 指标`);
      }
    }

    for (const key of Object.keys(r.delta ?? {})) {
      if (!allowedMetrics.has(key)) {
        errors.push(`演进第 ${expectedRound} 轮 delta 包含非 ${artifact.taskFamily} 指标: ${key}`);
      }
    }

    if (r.blockers !== undefined) {
      if (r.blockers.length === 0) {
        errors.push(`演进第 ${expectedRound} 轮 blockers 为空时必须省略`);
      }
      for (const b of r.blockers) {
        if (!allowedMetrics.has(b) && b !== "compositeScore") {
          errors.push(`演进第 ${expectedRound} 轮 blocker (${b}) 不属于 ${artifact.taskFamily} 指标`);
        }
      }
    }
  }

  const lastRound = evo.rounds[evo.rounds.length - 1];
  if (lastRound.candidateId !== artifact.selectedCandidateId) {
    errors.push(`演进末轮 candidateId (${lastRound.candidateId}) 必须与 selectedCandidateId (${artifact.selectedCandidateId}) 一致`);
  }

  const shouldPassEvolution = evo.stopReason === "passed";
  const evolutionCheck = artifact.qualityGate.checks.evolutionPassed;
  if (typeof evolutionCheck !== "boolean") {
    errors.push("演进 Artifact 缺少 qualityGate.checks.evolutionPassed");
  } else if (evolutionCheck !== shouldPassEvolution) {
    errors.push(`qualityGate.checks.evolutionPassed (${String(evolutionCheck)}) 必须等于 stopReason=="passed" (${String(shouldPassEvolution)})`);
  }

  if (shouldPassEvolution) {
    if (lastRound.blockers && lastRound.blockers.length > 0) {
      errors.push("演进 stopReason=passed 时末轮不应包含 blockers");
    }
  } else {
    if (artifact.qualityGate.status !== "FAIL") {
      errors.push(`演进 stopReason=${evo.stopReason} 非 passed，qualityGate.status 必须为 FAIL`);
    }
    const nonEmptyReasons = (artifact.qualityGate.reasons ?? []).filter((reason) => reason.trim().length > 0);
    if (nonEmptyReasons.length === 0) {
      errors.push(`演进 stopReason=${evo.stopReason} 时 qualityGate.reasons 必须提供明确原因`);
    }
  }

  return errors;
}

function closeEnough(a: number, b: number): boolean {
  return Math.abs(a - b) <= ROUNDING_EPS;
}

export function evaluatePromotionEligibility(artifact: PromotionCheckInput): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (artifact.source !== "staging") {
    reasons.push(`artifact source ${JSON.stringify(artifact.source)} is not staging`);
  }
  if (artifact.qualityGate.status !== "PASS") {
    reasons.push("qualityGate is not PASS");
  }
  if (artifact.stagingStatus !== "PASS") {
    reasons.push("stagingStatus is not PASS");
  }

  const holdoutBlock = roleHoldoutBlock(artifact);
  if (holdoutBlock) reasons.push(holdoutBlock);

  const evo = artifact.traceSummary.evolution;
  if (!evo) {
    if ("evolutionPassed" in artifact.qualityGate.checks) {
      reasons.push("无 evolution 记录却包含 qualityGate.checks.evolutionPassed");
    }
    return { allowed: reasons.length === 0, reasons };
  }

  const evoErrors = validateEvolutionConsistency(artifact);
  for (const err of evoErrors) {
    reasons.push(err);
  }
  if (evo.stopReason !== "passed") {
    reasons.push(`evolution stopReason is ${evo.stopReason}, not passed`);
  }

  // Required checks must exist and be true.
  const requiredChecks: readonly string[] =
    artifact.taskFamily === "role-dialogue"
      ? [...REQUIRED_EVOLUTION_BASE_CHECKS, ...REQUIRED_ROLE_EVOLUTION_CHECKS]
      : [...REQUIRED_EVOLUTION_BASE_CHECKS, ...REQUIRED_STORY_EVOLUTION_CHECKS];
  for (const key of requiredChecks) {
    if (artifact.qualityGate.checks[key] !== true) {
      reasons.push(`missing or failed required check: ${key}`);
    }
  }
  if (!Object.values(artifact.qualityGate.checks).every(Boolean)) {
    reasons.push("not all qualityGate.checks are true");
  }

  // Complete counts and candidate/baseline identity binding.
  const base = artifact.baselineSummary;
  const cand = artifact.candidateSummary;
  if (!base || !cand) {
    reasons.push("missing baselineSummary or candidateSummary");
  } else {
    if (artifact.baselineCandidateId && artifact.selectedCandidateId === artifact.baselineCandidateId) {
      reasons.push("selectedCandidateId must differ from baselineCandidateId");
    }
    if (cand.candidateId !== artifact.selectedCandidateId) {
      reasons.push("candidateSummary.candidateId mismatch");
    }
    if (artifact.baselineCandidateId && base.candidateId !== artifact.baselineCandidateId) {
      reasons.push("baselineSummary.candidateId mismatch");
    }
    if (cand.total <= 0 || base.total <= 0 || cand.total !== base.total) {
      reasons.push(`incomplete or mismatched total counts (candidate=${cand.total}, baseline=${base.total})`);
    }
    if (cand.completed !== cand.total || cand.errors > 0 || cand.timeouts > 0) {
      reasons.push("candidate evaluation is incomplete or has errors/timeouts");
    }
    if (base.completed !== base.total || base.errors > 0 || base.timeouts > 0) {
      reasons.push("baseline evaluation is incomplete or has errors/timeouts");
    }
    if (cand.holdoutTotal <= 0 || base.holdoutTotal <= 0 || cand.holdoutTotal !== base.holdoutTotal) {
      reasons.push(`incomplete or mismatched holdoutTotal (candidate=${cand.holdoutTotal}, baseline=${base.holdoutTotal})`);
    }
    if (cand.holdoutErrors > 0 || base.holdoutErrors > 0) {
      reasons.push(`holdoutErrors must be 0 (candidate=${cand.holdoutErrors}, baseline=${base.holdoutErrors})`);
    }
  }

  // Verify means match deltas within 6-decimal rounding tolerance, and enforce family rules.
  const m = artifact.metrics;
  if (!m) {
    reasons.push("missing metrics");
  } else {
    if (!closeEnough(m.candidateComposite - m.baselineComposite, m.compositeDelta)) {
      reasons.push("compositeDelta does not match candidateComposite - baselineComposite");
    }
    if (base && !closeEnough(base.compositeScore, m.baselineComposite)) {
      reasons.push("baselineSummary.compositeScore does not match metrics.baselineComposite");
    }
    if (cand && !closeEnough(cand.compositeScore, m.candidateComposite)) {
      reasons.push("candidateSummary.compositeScore does not match metrics.candidateComposite");
    }
    if (!(m.compositeDelta > 0)) {
      reasons.push(`compositeDelta (${m.compositeDelta}) must be > 0`);
    }

    const familyDims = FAMILY_METRICS[artifact.taskFamily];
    for (const dim of familyDims) {
      const baseVal = m.baseline?.[dim];
      const candVal = m.candidate?.[dim];
      const deltaVal = m.delta?.[dim];
      if (
        typeof baseVal !== "number" || !Number.isFinite(baseVal) ||
        typeof candVal !== "number" || !Number.isFinite(candVal) ||
        typeof deltaVal !== "number" || !Number.isFinite(deltaVal)
      ) {
        reasons.push(`missing ${dim} baseline/candidate/delta metric`);
        continue;
      }
      if (!closeEnough(candVal - baseVal, deltaVal)) {
        reasons.push(`${dim} delta (${deltaVal}) does not match candidate (${candVal}) - baseline (${baseVal})`);
      }
      if (base?.metrics && typeof base.metrics[dim] === "number" && !closeEnough(base.metrics[dim], baseVal)) {
        reasons.push(`baselineSummary.metrics.${dim} does not match metrics.baseline.${dim}`);
      }
      if (cand?.metrics && typeof cand.metrics[dim] === "number" && !closeEnough(cand.metrics[dim], candVal)) {
        reasons.push(`candidateSummary.metrics.${dim} does not match metrics.candidate.${dim}`);
      }
      if (artifact.taskFamily === "role-dialogue" && dim === "empathy") {
        if (!(deltaVal > 0) || !(candVal > baseVal)) {
          reasons.push(`role-dialogue empathy must strictly improve (delta=${deltaVal})`);
        }
      } else if (deltaVal < 0 || candVal + ROUNDING_EPS < baseVal) {
        reasons.push(`${artifact.taskFamily} ${dim} regressed (delta=${deltaVal})`);
      }
    }
  }

  // Final round training delta check: empathy strict improvement + other 4 non-regressing (role-dialogue), or both non-regressing (story-qa).
  const lastRound = evo.rounds[evo.rounds.length - 1];
  if (lastRound) {
    if (artifact.taskFamily === "role-dialogue") {
      const empTrain = lastRound.delta.empathy;
      if (typeof empTrain !== "number" || !Number.isFinite(empTrain) || !(empTrain > 0)) {
        reasons.push(`final round training empathy delta must be > 0 (got ${String(empTrain)})`);
      }
      for (const dim of ["liveliness", "voice", "characterConsistency", "emotion"] as const) {
        const val = lastRound.delta[dim];
        if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
          reasons.push(`final round training ${dim} delta regressed or missing (got ${String(val)})`);
        }
      }
    } else if (artifact.taskFamily === "story-qa") {
      for (const dim of ["evidence", "citationSafety"] as const) {
        const val = lastRound.delta[dim];
        if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
          reasons.push(`final round training ${dim} delta regressed or missing (got ${String(val)})`);
        }
      }
    }
  }

  return { allowed: reasons.length === 0, reasons };
}
