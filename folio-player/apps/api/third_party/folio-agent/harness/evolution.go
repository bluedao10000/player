package harness

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// evolutionTrainingFeedback carries strictly training-only summary signals into
// the prompt parameter rewriter. It never contains holdout data, overall
// metrics, grader verdicts, raw model outputs, or fixture questions.
type evolutionTrainingFeedback struct {
	TaskFamily   string
	FixtureSetID string
	MetricDeltas map[string]float64
	Blockers     []string
}

type evolutionStrategySpec struct {
	paramKey string
	tiers    [2]string
}

const (
	empathyPacingParamKey     = "empathy_pacing"
	empathyPacingReplacedRule = "先辨清对方眼下是要接茬逗趣、顾全颜面，还是只需有人静静听着；顺着两人当下的说话分寸回应，别把每回开口都揉成千篇一律的安抚或劝导。"
)

var roleDialogueV2StrategyBlocks = map[string]evolutionStrategySpec{
	MetricEmpathy: {
		paramKey: "empathy_focus",
		tiers: [2]string{
			"对方抛梗就顺势接住同乐，真困顿露头再收起玩笑；见其强撑遮掩时顺手递个台阶、不下评判；从前文细处或称呼里轻护一笔，不借对方遭遇拐回自家戏码；对方想静或拒劝便止步留白。",
			"把没说破的挂念收进角色自己的一次微顿、改口或轻描淡写里，让关切贴着人物性情自然透出，不端说教架子；绝不强加反问、硬塞动作或凭空添油加醋，对方画下边界就干脆收住。",
		},
	},
	MetricLiveliness: {
		paramKey: "liveliness_focus",
		tiers: [2]string{
			"顺着对方刚落下的话茬、旧梗或前文细处自然接续，可轻巧呼应或临场改口；避开套路化动作与固定收尾，不必硬挂反问。",
			"随对话流向换招接话，用贴合人物习性的细微转折和呼吸感破除模板味，不机械复述神态，不强行推动剧情。",
		},
	},
	MetricVoice: {
		paramKey: "voice_focus",
		tiers: [2]string{
			"守住人物独有的语速、遣词习惯与分寸感，删净客服式安抚和通用书面套话，句式长短贴合角色口吻。",
			"直接用角色本人的腔调与眼界说话，去掉空泛排比和现代心理辅导腔，让每句对白一听便知出自此人。",
		},
	},
	MetricEmotion: {
		paramKey: "emotion_focus",
		tiers: [2]string{
			"心绪借语气轻重、话头收放和点到为止的停顿带出来，随对象与当下冷暖自然转弯；不把难过演成哭腔说理，也不拿同一副温柔面具应付所有人。",
			"真在意往往藏在半句吞吐、轻叹或转瞬收住的口吻里，神态与台词同频而不抢戏；不堆砌抒情词藻，不硬造动作桥段，留出人物独有的克制与温度。",
		},
	},
	MetricCharacterConsistency: {
		paramKey: "character_focus",
		tiers: [2]string{
			"严守人物时代语境、性情底色与已知见识，不跳戏、不借现代概念说理；接梗、递台阶与表达关切皆按角色本色分寸行事。",
			"始终立在角色当下处境与认知边界内回应，绝不编造未知设定，以人物独有的傲气、克制或热忱区分同题作答。",
		},
	},
}

var storyQAStrategyBlocks = map[string]evolutionStrategySpec{
	MetricCitationSafety: {
		paramKey: "citation_focus",
		tiers: [2]string{
			"仅引用本次提供的有效卡片编号并精准绑定对应段落，严禁编造、混用或越界引用未给出的出处。",
			"逐段校验引用标记与已提供卡片集合完全一致，无可靠来源的细节宁可省略也不虚构出处。",
		},
	},
	MetricEvidence: {
		paramKey: "evidence_focus",
		tiers: [2]string{
			"紧扣给定原文卡片逐点作答，结论均有明确文本依据支撑，不脑补未出现情节，表述简明准确。",
			"先核对各段事实与原文证据一一对应，删除无据推断与泛泛概括，确保每个核心判断都落在已给片段上。",
		},
	},
}

type stagingEvolutionParams struct {
	manifest            Manifest
	set                 FixtureSet
	provider            StagingProvider
	opts                StagingEvalOptions
	nowFn               func() time.Time
	source              string
	holdoutFilter       HoldoutFilter
	baselineCfg         CandidateConfig
	seedCfg             CandidateConfig
	baselineCandidateID string
	manifestHash        string
	trainingHash        string
	metricDims          []string
	metricWeights       map[string]float64
	gatePolicy          QualityGatePolicy
	stagingPolicy       StagingPolicy
}

func evaluateStagingEvolution(ctx context.Context, p stagingEvolutionParams) (EvalArtifact, error) {
	training := cloneFixtures(p.set.Fixtures)
	holdout := selectHoldout(p.set, p.manifest.Holdout.IDs)

	buildArtifact := func(
		selectedID string,
		selectedCfg CandidateConfig,
		baseEval, candEval Evaluation,
		baseTiming, candTiming *timingRecorder,
		evo *EvolutionSummary,
		ranHoldout, technicalFailure bool,
	) (EvalArtifact, error) {
		return assembleStagingArtifact(stagingArtifactInput{
			manifest:            p.manifest,
			set:                 p.set,
			manifestHash:        p.manifestHash,
			trainingHash:        p.trainingHash,
			source:              p.source,
			optsRunID:           p.opts.RunID,
			nowFn:               p.nowFn,
			baselineCandidateID: p.baselineCandidateID,
			selectedCandidateID: selectedID,
			baselineCfg:         p.baselineCfg,
			selectedCfg:         selectedCfg,
			baseEval:            baseEval,
			candEval:            candEval,
			baselineTiming:      baseTiming,
			candidateTiming:     candTiming,
			metricDims:          p.metricDims,
			metricWeights:       p.metricWeights,
			gatePolicy:          p.gatePolicy,
			stagingPolicy:       p.stagingPolicy,
			evolution:           evo,
			ranHoldout:          ranHoldout,
			technicalFailure:    technicalFailure,
		})
	}

	// Step 1: Fix one baseline evaluation on training fixtures only with the same model.
	baselineTiming := newTimingRecorder()
	baselineRunner, err := buildStagingRunner(p.manifest, p.set.ID, p.provider, baselineTiming, p.opts)
	if err != nil {
		return EvalArtifact{}, err
	}

	if ctx.Err() != nil {
		seedID := StableCandidateID(p.manifest.ID, p.seedCfg)
		evo := &EvolutionSummary{
			MaxRounds:  p.opts.EvolutionRounds,
			StopReason: EvolutionStopTechnical,
			Rounds: []EvolutionRoundSummary{{
				Round:       1,
				CandidateID: seedID,
				Focus:       "seed",
				Delta:       map[string]float64{},
			}},
		}
		return buildArtifact(
			seedID, p.seedCfg,
			Evaluation{CandidateID: p.baselineCandidateID}, Evaluation{CandidateID: seedID},
			baselineTiming, newTimingRecorder(),
			evo, false, true,
		)
	}

	baseTrainEval, baseFailFast := runEvolutionEvaluationFailFast(
		ctx, p.manifest.ID, p.baselineCandidateID, p.manifest.TaskFamily, p.set.ID,
		baselineRunner, baselineTiming, p.baselineCfg, training, false,
	)
	baseTrainSide, _ := summarizeStagingSide("baseline", baseTrainEval, baselineTiming, p.metricDims, p.metricWeights)
	if baseFailFast || ctx.Err() != nil || !isTrainingSideTechnicallyValid(p.manifest.TaskFamily, p.set.ID, baseTrainEval, len(training), baseTrainSide, p.stagingPolicy, true) {
		seedID := StableCandidateID(p.manifest.ID, p.seedCfg)
		evo := &EvolutionSummary{
			MaxRounds:  p.opts.EvolutionRounds,
			StopReason: EvolutionStopTechnical,
			Rounds: []EvolutionRoundSummary{{
				Round:       1,
				CandidateID: seedID,
				Focus:       "seed",
				Delta:       map[string]float64{},
			}},
		}
		return buildArtifact(
			seedID, p.seedCfg,
			baseTrainEval, Evaluation{CandidateID: seedID},
			baselineTiming, newTimingRecorder(),
			evo, false, true,
		)
	}

	// Step 2: Training-only closed-loop evolution (up to p.opts.EvolutionRounds).
	roleV2 := isRoleDialogueV2(p.manifest.TaskFamily, p.set.ID)
	seenParams := map[string]bool{
		canonicalEvolutionDedupSignature(roleV2, p.baselineCfg.Parameters): true,
		canonicalEvolutionDedupSignature(roleV2, p.seedCfg.Parameters):     true,
	}

	currentCfg := cloneCandidateConfig(p.seedCfg)
	parentCandidateID := ""
	currentFocus := "seed"

	rounds := make([]EvolutionRoundSummary, 0, p.opts.EvolutionRounds)
	stopReason := EvolutionStopBudget
	trainingPassed := false

	var lastCandCfg CandidateConfig
	var lastCandID string
	var lastCandTrainEval Evaluation
	var lastCandTiming *timingRecorder
	var lastCandRunner CandidateRunner

	for round := 1; round <= p.opts.EvolutionRounds; round++ {
		candID := StableCandidateID(p.manifest.ID, currentCfg)
		lastCandCfg = cloneCandidateConfig(currentCfg)
		lastCandID = candID

		if ctx.Err() != nil {
			rounds = append(rounds, EvolutionRoundSummary{
				Round:             round,
				CandidateID:       candID,
				ParentCandidateID: parentCandidateID,
				Focus:             currentFocus,
				Delta:             map[string]float64{},
			})
			lastCandTrainEval = Evaluation{CandidateID: candID}
			lastCandTiming = newTimingRecorder()
			stopReason = EvolutionStopTechnical
			break
		}

		roundTiming := newTimingRecorder()
		roundRunner, err := buildStagingRunner(p.manifest, p.set.ID, p.provider, roundTiming, p.opts)
		if err != nil {
			return EvalArtifact{}, err
		}

		candTrainEval, candFailFast := runEvolutionEvaluationFailFast(
			ctx, p.manifest.ID, candID, p.manifest.TaskFamily, p.set.ID,
			roundRunner, roundTiming, currentCfg, training, false,
		)
		lastCandTrainEval = candTrainEval
		lastCandTiming = roundTiming
		lastCandRunner = roundRunner

		candTrainSide, _ := summarizeStagingSide("candidate", candTrainEval, roundTiming, p.metricDims, p.metricWeights)
		baseComp, candComp := computePoolComposites(
			p.baselineCandidateID, candID,
			p.baselineCfg, currentCfg,
			baseTrainEval, candTrainEval,
			baseTrainSide.Metrics, candTrainSide.Metrics,
			p.metricDims, p.metricWeights,
		)
		baseTrainSide.Composite = baseComp
		candTrainSide.Composite = candComp

		// Halt immediately on any technical / timeout / incomplete / performance / cancel failure.
		if candFailFast || ctx.Err() != nil || !isTrainingSideTechnicallyValid(p.manifest.TaskFamily, p.set.ID, candTrainEval, len(training), candTrainSide, p.stagingPolicy, false) {
			rounds = append(rounds, EvolutionRoundSummary{
				Round:             round,
				CandidateID:       candID,
				ParentCandidateID: parentCandidateID,
				Focus:             currentFocus,
				Delta:             map[string]float64{},
			})
			stopReason = EvolutionStopTechnical
			break
		}

		roundDelta := computeTrainingMetricDelta(p.manifest.TaskFamily, p.set.ID, baseTrainSide.Metrics, candTrainSide.Metrics)
		blockers := evaluateEvolutionTrainingBlockers(
			p.manifest.TaskFamily, p.set.ID,
			p.baselineCandidateID, candID,
			baseTrainSide, candTrainSide,
			p.gatePolicy,
		)

		rounds = append(rounds, EvolutionRoundSummary{
			Round:             round,
			CandidateID:       candID,
			ParentCandidateID: parentCandidateID,
			Focus:             currentFocus,
			Delta:             roundDelta,
			Blockers:          blockers,
		})

		if len(blockers) == 0 {
			trainingPassed = true
			break
		}

		if round == 1 && isTrainingBaselineAtCeiling(p.manifest.TaskFamily, p.set.ID, baseTrainSide.Metrics) {
			stopReason = EvolutionStopPlateau
			break
		}

		if round == p.opts.EvolutionRounds {
			stopReason = EvolutionStopBudget
			break
		}

		// Strictly training-only feedback into prompt parameter rewriter.
		feedback := evolutionTrainingFeedback{
			TaskFamily:   p.manifest.TaskFamily,
			FixtureSetID: p.set.ID,
			MetricDeltas: cloneFloatMap(roundDelta),
			Blockers:     append([]string(nil), blockers...),
		}
		nextCfg, nextFocus, isDup := rewriteCandidateFromTrainingFeedback(currentCfg, feedback, seenParams)
		if isDup {
			stopReason = EvolutionStopDuplicate
			break
		}
		if err := validateProposedCandidate(nextCfg, p.holdoutFilter); err != nil {
			stopReason = EvolutionStopValidation
			break
		}

		seenParams[canonicalEvolutionDedupSignature(roleV2, nextCfg.Parameters)] = true
		parentCandidateID = candID
		currentFocus = nextFocus
		currentCfg = nextCfg
	}

	// Step 3: If training did NOT pass, emit blocked training-only artifact (0 holdout).
	if !trainingPassed {
		evo := &EvolutionSummary{
			MaxRounds:  p.opts.EvolutionRounds,
			StopReason: stopReason,
			Rounds:     rounds,
		}
		return buildArtifact(
			lastCandID, lastCandCfg,
			baseTrainEval, lastCandTrainEval,
			baselineTiming, lastCandTiming,
			evo, false, stopReason == EvolutionStopTechnical,
		)
	}

	// Step 4: Training passed -> run holdout ONCE ONLY with per-case fail-fast.
	// If baseline holdout fails technically, do NOT send candidate holdout requests.
	baseHoldoutEval, baseHoldoutFailFast := runEvolutionEvaluationFailFast(
		ctx, p.manifest.ID, p.baselineCandidateID, p.manifest.TaskFamily, p.set.ID,
		baselineRunner, baselineTiming, p.baselineCfg, holdout, true,
	)
	baseHoldoutBad := baseHoldoutFailFast ||
		ctx.Err() != nil ||
		baseHoldoutEval.Summary.Total != len(holdout) ||
		baseHoldoutEval.Summary.Errors > 0 ||
		!areRequiredMetricsComplete(p.manifest.TaskFamily, p.set.ID, baseHoldoutEval)

	var candHoldoutEval Evaluation
	var candHoldoutFailFast bool
	if baseHoldoutBad {
		candHoldoutEval = Evaluation{CandidateID: lastCandID}
	} else {
		candHoldoutEval, candHoldoutFailFast = runEvolutionEvaluationFailFast(
			ctx, p.manifest.ID, lastCandID, p.manifest.TaskFamily, p.set.ID,
			lastCandRunner, lastCandTiming, lastCandCfg, holdout, true,
		)
	}

	baseFullEval := mergeEvaluations(baseTrainEval, baseHoldoutEval)
	candFullEval := mergeEvaluations(lastCandTrainEval, candHoldoutEval)

	holdoutTechnical := baseHoldoutBad ||
		candHoldoutFailFast ||
		ctx.Err() != nil ||
		candHoldoutEval.Summary.Total != len(holdout) ||
		candHoldoutEval.Summary.Errors > 0 ||
		!areRequiredMetricsComplete(p.manifest.TaskFamily, p.set.ID, candHoldoutEval)

	evo := &EvolutionSummary{
		MaxRounds:  p.opts.EvolutionRounds,
		StopReason: EvolutionStopPassed, // finalized inside assembleStagingArtifact
		Rounds:     rounds,
	}
	return buildArtifact(
		lastCandID, lastCandCfg,
		baseFullEval, candFullEval,
		baselineTiming, lastCandTiming,
		evo, true, holdoutTechnical,
	)
}

// runEvolutionEvaluationFailFast runs fixtures sequentially for evolution mode
// only, stopping immediately after the first case that errors, times out, lacks
// valid required metrics, or encounters a canceled context. Legacy staging paths
// continue to use runEvaluation unchanged.
func runEvolutionEvaluationFailFast(
	ctx context.Context,
	manifestID, candidateID, taskFamily, fixtureSetID string,
	runner CandidateRunner,
	timing *timingRecorder,
	config CandidateConfig,
	fixtures []Fixture,
	heldOut bool,
) (Evaluation, bool) {
	evaluation := Evaluation{CandidateID: candidateID, Cases: make([]CaseResult, 0, len(fixtures))}
	required := requiredMetricsForRun(taskFamily, fixtureSetID)
	failedFast := false

	for _, source := range fixtures {
		if ctx.Err() != nil {
			failedFast = true
			break
		}
		fixture := source
		fixture.Payload = append([]byte(nil), source.Payload...)
		trace, err := runner.Run(ctx, cloneCandidateConfig(config), fixture)
		if trace.SchemaVersion == "" {
			trace = NewTrace(manifestID, fixture.ID, candidateID, "", fixture.HashSHA256)
		}
		if trace.CandidateID == "" {
			trace.CandidateID = candidateID
		}
		if trace.TaskID == "" {
			trace.TaskID = fixture.ID
		}
		if trace.RunID == "" {
			trace.RunID = strings.Join([]string{candidateID, fixture.ID}, "/")
		}
		if trace.FixtureHash == "" {
			trace.FixtureHash = fixture.HashSHA256
		}
		if traceErr := trace.Validate(); traceErr != nil {
			if err == nil {
				err = traceErr
			}
			trace = NewTrace(manifestID, fixture.ID, candidateID, strings.Join([]string{candidateID, fixture.ID}, "/"), fixture.HashSHA256)
			trace.SetError("invalid_trace", traceErr.Error())
		}
		result := CaseResult{CandidateID: candidateID, FixtureID: fixture.ID, Holdout: heldOut, Trace: trace}
		if err != nil {
			result.Error = err.Error()
			result.Trace.SetError("adapter_failed", err.Error())
		}
		if traceErr := result.Trace.Validate(); traceErr != nil {
			if result.Error == "" {
				result.Error = traceErr.Error()
			}
			result.Trace.SetError("invalid_trace", traceErr.Error())
		}
		evaluation.Cases = append(evaluation.Cases, result)

		if result.Error != "" || ctx.Err() != nil || (timing != nil && timing.get(fixture.ID).timeout) || !caseHasValidRequiredMetrics(result.Trace, required) {
			failedFast = true
			break
		}
	}

	evaluation.Summary = EvaluationSummary{CandidateID: candidateID, Total: len(evaluation.Cases)}
	for _, result := range evaluation.Cases {
		if result.Error == "" {
			evaluation.Summary.Completed++
		} else {
			evaluation.Summary.Errors++
			if result.Holdout {
				evaluation.Summary.HoldoutErrors++
			}
		}
		if result.Holdout {
			evaluation.Summary.HoldoutTotal++
		}
	}
	return evaluation, failedFast
}

func caseHasValidRequiredMetrics(tr Trace, required []string) bool {
	if len(required) == 0 {
		return false
	}
	obs := ExtractTraceMetrics(tr)
	for _, dim := range required {
		v, ok := obs[dim]
		if !ok || !isFinite(v) || v < 0 || v > 1 {
			return false
		}
	}
	return true
}

func computePoolComposites(
	baselineID, candidateID string,
	baselineCfg, candidateCfg CandidateConfig,
	baseEval, candEval Evaluation,
	baseMetrics, candMetrics map[string]float64,
	dims []string,
	weights map[string]float64,
) (float64, float64) {
	baseCand := EvaluatedCandidate{
		Label:       "baseline",
		Origin:      "baseline",
		CandidateID: baselineID,
		IsBaseline:  true,
		Config:      cloneCandidateConfig(baselineCfg),
		Evaluation:  baseEval,
		Metrics:     MetricSummary{Values: cloneFloatMap(baseMetrics)},
	}
	candCand := EvaluatedCandidate{
		Label:       "candidate",
		Origin:      "staging",
		CandidateID: candidateID,
		IsBaseline:  false,
		Config:      cloneCandidateConfig(candidateCfg),
		Evaluation:  candEval,
		Metrics:     MetricSummary{Values: cloneFloatMap(candMetrics)},
	}
	ranks := RankCandidates([]EvaluatedCandidate{baseCand, candCand}, dims, weights)
	var baseComp, candComp float64
	for _, r := range ranks {
		if r.CandidateID == baselineID {
			baseComp = r.CompositeScore
		}
		if r.CandidateID == candidateID {
			candComp = r.CompositeScore
		}
	}
	return baseComp, candComp
}

func isTrainingSideTechnicallyValid(
	taskFamily, fixtureSetID string,
	eval Evaluation,
	expectedTotal int,
	side StagingSideSummary,
	policy StagingPolicy,
	isBaseline bool,
) bool {
	if eval.Summary.Total == 0 || eval.Summary.Total != expectedTotal || eval.Summary.Completed != eval.Summary.Total || eval.Summary.Errors > 0 {
		return false
	}
	if side.Timeouts > 0 {
		return false
	}
	if !areRequiredMetricsComplete(taskFamily, fixtureSetID, eval) {
		return false
	}
	if !isBaseline {
		if side.ErrorRate > policy.MaxErrorRate || side.TimeoutRate > policy.MaxTimeoutRate {
			return false
		}
		if policy.MaxP95LatencyMs > 0 && side.Latency.Total.P95Ms > policy.MaxP95LatencyMs {
			return false
		}
		if policy.MaxP95TTFTMs > 0 && side.Latency.TTFT.P95Ms > policy.MaxP95TTFTMs {
			return false
		}
	}
	return true
}

func areRequiredMetricsComplete(taskFamily, fixtureSetID string, eval Evaluation) bool {
	required := requiredMetricsForRun(taskFamily, fixtureSetID)
	if len(eval.Cases) == 0 || len(required) == 0 {
		return false
	}
	for _, cr := range eval.Cases {
		if cr.Error != "" || !caseHasValidRequiredMetrics(cr.Trace, required) {
			return false
		}
	}
	return true
}

func computeTrainingMetricDelta(taskFamily, fixtureSetID string, baseMetrics, candMetrics map[string]float64) map[string]float64 {
	required := requiredMetricsForRun(taskFamily, fixtureSetID)
	delta := make(map[string]float64, len(required))
	for _, dim := range required {
		bv, bok := baseMetrics[dim]
		cv, cok := candMetrics[dim]
		if bok && cok && isFinite(bv) && isFinite(cv) {
			delta[dim] = roundScore(cv - bv)
		}
	}
	return delta
}

func evaluateEvolutionTrainingBlockers(
	taskFamily, fixtureSetID string,
	baselineID, candidateID string,
	baseSide, candSide StagingSideSummary,
	gatePolicy QualityGatePolicy,
) []string {
	var blockers []string
	addBlocker := func(name string) {
		if !slices.Contains(blockers, name) {
			blockers = append(blockers, name)
		}
	}

	if isRoleDialogueV2(taskFamily, fixtureSetID) {
		// Empathy must strictly improve over baseline and meet MinMetricScore.
		be, beOK := baseSide.Metrics[MetricEmpathy]
		ce, ceOK := candSide.Metrics[MetricEmpathy]
		if !beOK || !ceOK || scoreUnits(ce-be) <= 0 || ce < gatePolicy.MinMetricScore {
			addBlocker(MetricEmpathy)
		}
		// Other 4 dimensions must not regress and must meet MinMetricScore.
		for _, dim := range []string{MetricLiveliness, MetricCharacterConsistency, MetricVoice, MetricEmotion} {
			bv, bok := baseSide.Metrics[dim]
			cv, cok := candSide.Metrics[dim]
			if !bok || !cok || scoreUnits(cv-bv) < 0 || cv < gatePolicy.MinMetricScore {
				addBlocker(dim)
			}
		}
	} else if taskFamily == "story-qa" {
		// Story QA: evidence and citationSafety must not regress and must meet MinMetricScore.
		for _, dim := range []string{MetricCitationSafety, MetricEvidence} {
			bv, bok := baseSide.Metrics[dim]
			cv, cok := candSide.Metrics[dim]
			if !bok || !cok || scoreUnits(cv-bv) < 0 || cv < gatePolicy.MinMetricScore {
				addBlocker(dim)
			}
		}
	}

	// Composite must strictly win over baseline and meet MinCompositeScore.
	if scoreUnits(candSide.Composite-baseSide.Composite) <= 0 || candSide.Composite < gatePolicy.MinCompositeScore {
		addBlocker("compositeScore")
	}

	if candidateID == baselineID && len(blockers) == 0 {
		if isRoleDialogueV2(taskFamily, fixtureSetID) {
			addBlocker(MetricEmpathy)
		} else {
			addBlocker(MetricEvidence)
		}
	}
	return blockers
}

// rewriteCandidateFromTrainingFeedback mutates CandidateConfig.Parameters using
// curated Chinese strategy blocks driven strictly by training-only summary
// feedback. It deduplicates by canonical Parameters content so a rewrite never
// succeeds by merely changing an ID.
func rewriteCandidateFromTrainingFeedback(
	current CandidateConfig,
	feedback evolutionTrainingFeedback,
	seenParams map[string]bool,
) (CandidateConfig, string, bool) {
	roleV2 := isRoleDialogueV2(feedback.TaskFamily, feedback.FixtureSetID)
	var specs map[string]evolutionStrategySpec
	var dimOrder []string
	if roleV2 {
		specs = roleDialogueV2StrategyBlocks
		dimOrder = []string{
			MetricEmpathy,
			MetricLiveliness,
			MetricCharacterConsistency,
			MetricVoice,
			MetricEmotion,
		}
	} else {
		specs = storyQAStrategyBlocks
		dimOrder = []string{
			MetricCitationSafety,
			MetricEvidence,
		}
	}

	focus := selectEvolutionFocus(roleV2, feedback.Blockers, feedback.MetricDeltas, dimOrder)
	targetDims := make([]string, 0, len(dimOrder))
	for _, dim := range dimOrder {
		if slices.Contains(feedback.Blockers, dim) {
			targetDims = append(targetDims, dim)
		}
	}
	hasMetricBlocker := len(targetDims) > 0
	if !hasMetricBlocker && focus != "" {
		targetDims = append(targetDims, focus)
	}

	next := cloneCandidateConfig(current)
	if next.Parameters == nil {
		next.Parameters = make(map[string]string, len(targetDims))
	}

	changed := false
	for _, dim := range targetDims {
		spec, ok := specs[dim]
		if !ok {
			continue
		}
		if advanceStrategyParameter(next.Parameters, spec) {
			changed = true
		}
	}

	sig := canonicalEvolutionDedupSignature(roleV2, next.Parameters)
	if !changed || seenParams[sig] {
		return CandidateConfig{}, focus, true
	}
	// Only after a real, non-duplicate parameter change is committed on
	// role-dialogue-v2, replace any legacy empathy_pacing rule with the concise
	// Chinese conditional guidance so it stops steering replies into lecturing.
	if roleV2 {
		if _, hasLegacyPacing := next.Parameters[empathyPacingParamKey]; hasLegacyPacing {
			next.Parameters[empathyPacingParamKey] = empathyPacingReplacedRule
		}
	}
	return next, focus, false
}

func isTrainingBaselineAtCeiling(taskFamily, fixtureSetID string, baseMetrics map[string]float64) bool {
	ceiling := scoreUnits(1.0)
	if isRoleDialogueV2(taskFamily, fixtureSetID) {
		be, ok := baseMetrics[MetricEmpathy]
		return ok && isFinite(be) && scoreUnits(be) >= ceiling
	}
	if taskFamily == "story-qa" {
		bev, okEv := baseMetrics[MetricEvidence]
		bcit, okCit := baseMetrics[MetricCitationSafety]
		return okEv && okCit && isFinite(bev) && isFinite(bcit) &&
			scoreUnits(bev) >= ceiling && scoreUnits(bcit) >= ceiling
	}
	return false
}

func selectEvolutionFocus(roleV2 bool, blockers []string, deltas map[string]float64, dimOrder []string) string {
	// Empathy always takes top priority in role-dialogue-v2.
	if roleV2 && slices.Contains(blockers, MetricEmpathy) {
		return MetricEmpathy
	}
	var metricBlockers []string
	for _, dim := range dimOrder {
		if slices.Contains(blockers, dim) {
			metricBlockers = append(metricBlockers, dim)
		}
	}
	if len(metricBlockers) > 0 {
		// Pick the blocker with the most negative delta; tie-break by dimOrder.
		best := metricBlockers[0]
		bestUnits := scoreUnits(deltas[best])
		for _, dim := range metricBlockers[1:] {
			u := scoreUnits(deltas[dim])
			if u < bestUnits {
				best = dim
				bestUnits = u
			}
		}
		return best
	}
	// Composite-only failure fallback: pick lowest delta dimension in dimOrder.
	if len(dimOrder) == 0 {
		return ""
	}
	best := dimOrder[0]
	bestUnits := scoreUnits(deltas[best])
	for _, dim := range dimOrder[1:] {
		u := scoreUnits(deltas[dim])
		if u < bestUnits {
			best = dim
			bestUnits = u
		}
	}
	return best
}

func advanceStrategyParameter(params map[string]string, spec evolutionStrategySpec) bool {
	cur := strings.TrimSpace(params[spec.paramKey])
	switch cur {
	case spec.tiers[1]:
		return false
	case spec.tiers[0]:
		params[spec.paramKey] = spec.tiers[1]
		return true
	default:
		params[spec.paramKey] = spec.tiers[0]
		return true
	}
}

func canonicalParametersSignature(params map[string]string) string {
	return canonicalEvolutionDedupSignature(false, params)
}

// canonicalEvolutionDedupSignature hashes normalized Parameters content for
// deduplication. On role-dialogue-v2 it excludes empathy_pacing so replacing
// legacy empathy_pacing alone can never satisfy deduplication.
func canonicalEvolutionDedupSignature(excludeEmpathyPacing bool, params map[string]string) string {
	norm := make(map[string]string, len(params))
	for k, v := range params {
		tk := strings.TrimSpace(k)
		if tk == "" {
			continue
		}
		if excludeEmpathyPacing && tk == empathyPacingParamKey {
			continue
		}
		norm[tk] = strings.TrimSpace(v)
	}
	raw, _ := CanonicalJSON(norm)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func mergeEvaluations(trainEval, holdoutEval Evaluation) Evaluation {
	cases := make([]CaseResult, 0, len(trainEval.Cases)+len(holdoutEval.Cases))
	cases = append(cases, trainEval.Cases...)
	cases = append(cases, holdoutEval.Cases...)
	summary := EvaluationSummary{
		CandidateID: trainEval.CandidateID,
		Total:       len(cases),
	}
	for _, cr := range cases {
		if cr.Error == "" {
			summary.Completed++
		} else {
			summary.Errors++
			if cr.Holdout {
				summary.HoldoutErrors++
			}
		}
		if cr.Holdout {
			summary.HoldoutTotal++
		}
	}
	return Evaluation{
		CandidateID: trainEval.CandidateID,
		Cases:       cases,
		Summary:     summary,
	}
}

func evaluateEvolutionOverallDimensionGates(taskFamily, fixtureSetID string, baseMetrics, candMetrics map[string]float64) []roleDialogueV2DimGate {
	var out []roleDialogueV2DimGate
	checkStrict := func(dim, checkName string) {
		bv, bok := baseMetrics[dim]
		cv, cok := candMetrics[dim]
		if !bok || !cok || !isFinite(bv) || !isFinite(cv) {
			out = append(out, roleDialogueV2DimGate{
				dim:       dim,
				checkName: checkName,
				ok:        false,
				reason:    fmt.Sprintf("%s overall average missing or invalid (baseline=%t, candidate=%t)", dim, bok, cok),
			})
			return
		}
		if scoreUnits(cv-bv) <= 0 {
			out = append(out, roleDialogueV2DimGate{
				dim:       dim,
				checkName: checkName,
				ok:        false,
				reason:    fmt.Sprintf("%s overall average %.4f did not strictly improve over baseline %.4f", dim, cv, bv),
			})
			return
		}
		out = append(out, roleDialogueV2DimGate{dim: dim, checkName: checkName, ok: true})
	}
	checkNoRegression := func(dim, checkName string) {
		bv, bok := baseMetrics[dim]
		cv, cok := candMetrics[dim]
		if !bok || !cok || !isFinite(bv) || !isFinite(cv) {
			out = append(out, roleDialogueV2DimGate{
				dim:       dim,
				checkName: checkName,
				ok:        false,
				reason:    fmt.Sprintf("%s overall average missing or invalid (baseline=%t, candidate=%t)", dim, bok, cok),
			})
			return
		}
		if scoreUnits(cv-bv) < 0 {
			out = append(out, roleDialogueV2DimGate{
				dim:       dim,
				checkName: checkName,
				ok:        false,
				reason:    fmt.Sprintf("%s overall average %.4f regressed below baseline %.4f", dim, cv, bv),
			})
			return
		}
		out = append(out, roleDialogueV2DimGate{dim: dim, checkName: checkName, ok: true})
	}

	if isRoleDialogueV2(taskFamily, fixtureSetID) {
		checkStrict(MetricEmpathy, "empathyStrictImprovement")
		checkNoRegression(MetricVoice, "voiceNoRegression")
		checkNoRegression(MetricEmotion, "emotionNoRegression")
	} else if taskFamily == "story-qa" {
		checkNoRegression(MetricEvidence, "evidenceNoRegression")
		checkNoRegression(MetricCitationSafety, "citationSafetyNoRegression")
	}
	return out
}

func evaluateHoldoutGroupMetricMeans(taskFamily, fixtureSetID string, baseEval, candEval Evaluation) (bool, []string) {
	required := requiredMetricsForRun(taskFamily, fixtureSetID)
	var baseTraces, candTraces []Trace
	for _, cr := range baseEval.Cases {
		if cr.Holdout {
			baseTraces = append(baseTraces, cr.Trace)
		}
	}
	for _, cr := range candEval.Cases {
		if cr.Holdout {
			candTraces = append(candTraces, cr.Trace)
		}
	}
	if len(baseTraces) == 0 || len(candTraces) == 0 {
		return false, []string{"holdout group traces missing for metric mean check"}
	}
	baseMeans, _ := AggregateTraceMetrics(baseTraces)
	candMeans, _ := AggregateTraceMetrics(candTraces)
	var reasons []string
	for _, dim := range required {
		bv, bok := baseMeans[dim]
		cv, cok := candMeans[dim]
		if !bok || !cok || !isFinite(bv) || !isFinite(cv) {
			reasons = append(reasons, fmt.Sprintf("holdout %s mean missing or invalid (baseline=%t, candidate=%t)", dim, bok, cok))
			continue
		}
		if scoreUnits(cv-bv) < 0 {
			reasons = append(reasons, fmt.Sprintf("holdout %s mean %.4f regressed below baseline %.4f", dim, cv, bv))
		}
	}
	if len(reasons) > 0 {
		slices.Sort(reasons)
		return false, reasons
	}
	return true, nil
}

func verifyArtifactEvolution(a EvalArtifact) error {
	ev := a.TraceSummary.Evolution
	if ev == nil {
		return nil
	}
	if ev.MaxRounds < 1 || ev.MaxRounds > 3 {
		return fmt.Errorf("artifact: evolution.maxRounds must be in 1..3, got %d", ev.MaxRounds)
	}
	switch ev.StopReason {
	case EvolutionStopPassed, EvolutionStopBudget, EvolutionStopDuplicate, EvolutionStopTechnical, EvolutionStopValidation, EvolutionStopPlateau:
	default:
		return fmt.Errorf("artifact: unsupported evolution.stopReason %q", ev.StopReason)
	}
	if len(ev.Rounds) < 1 || len(ev.Rounds) > ev.MaxRounds {
		return fmt.Errorf("artifact: evolution.rounds length %d out of range 1..%d", len(ev.Rounds), ev.MaxRounds)
	}
	seenCandidates := make(map[string]bool, len(ev.Rounds))
	for i, r := range ev.Rounds {
		if r.Round != i+1 {
			return fmt.Errorf("artifact: evolution.rounds[%d].round must be %d, got %d", i, i+1, r.Round)
		}
		if strings.TrimSpace(r.CandidateID) == "" {
			return fmt.Errorf("artifact: evolution.rounds[%d].candidateId is required", i)
		}
		if seenCandidates[r.CandidateID] {
			return fmt.Errorf("artifact: duplicate evolution candidateId %q at round %d", r.CandidateID, r.Round)
		}
		seenCandidates[r.CandidateID] = true
		if strings.TrimSpace(r.Focus) == "" {
			return fmt.Errorf("artifact: evolution.rounds[%d].focus is required", i)
		}
		if i == 0 {
			if r.ParentCandidateID != "" {
				return errors.New("artifact: evolution.rounds[0].parentCandidateId must be omitted")
			}
			if r.Focus != "seed" {
				return fmt.Errorf("artifact: evolution.rounds[0].focus must be \"seed\", got %q", r.Focus)
			}
		} else {
			if strings.TrimSpace(r.ParentCandidateID) == "" {
				return fmt.Errorf("artifact: evolution.rounds[%d].parentCandidateId is required", i)
			}
			if r.ParentCandidateID != ev.Rounds[i-1].CandidateID {
				return fmt.Errorf("artifact: evolution.rounds[%d].parentCandidateId %q does not match previous round candidateId %q", i, r.ParentCandidateID, ev.Rounds[i-1].CandidateID)
			}
		}
		if r.Delta == nil {
			return fmt.Errorf("artifact: evolution.rounds[%d].delta must not be nil", i)
		}
	}
	lastRound := ev.Rounds[len(ev.Rounds)-1]
	if lastRound.CandidateID != a.SelectedCandidateID {
		return fmt.Errorf("artifact: final evolution round candidateId %q does not match selectedCandidateId %q", lastRound.CandidateID, a.SelectedCandidateID)
	}
	evolutionPassed, ok := a.QualityGate.Checks["evolutionPassed"]
	if !ok {
		return errors.New("artifact: qualityGate.checks.evolutionPassed is required when evolution is present")
	}
	expectedPassed := ev.StopReason == EvolutionStopPassed
	if evolutionPassed != expectedPassed {
		return fmt.Errorf("artifact: qualityGate.checks.evolutionPassed=%t does not match stopReason=%q", evolutionPassed, ev.StopReason)
	}
	if !expectedPassed {
		if a.QualityGate.Status != "FAIL" {
			return fmt.Errorf("artifact: qualityGate.status must be FAIL when evolution.stopReason=%q", ev.StopReason)
		}
		return nil
	}

	// Strict invariants for evolution.stopReason == "passed".
	if a.QualityGate.Status != "PASS" || a.StagingStatus != "PASS" {
		return fmt.Errorf("artifact: both qualityGate (%s) and stagingStatus (%s) must be PASS when evolution.stopReason=passed", a.QualityGate.Status, a.StagingStatus)
	}
	if len(lastRound.Blockers) > 0 {
		return fmt.Errorf("artifact: final evolution round must have no blockers when stopReason=passed, got %v", lastRound.Blockers)
	}
	if a.BaselineSummary.HoldoutTotal <= 0 || a.CandidateSummary.HoldoutTotal <= 0 || a.BaselineSummary.HoldoutTotal != a.CandidateSummary.HoldoutTotal {
		return fmt.Errorf("artifact: passed evolution requires equal non-zero holdout totals (baseline=%d, candidate=%d)", a.BaselineSummary.HoldoutTotal, a.CandidateSummary.HoldoutTotal)
	}
	if a.BaselineSummary.HoldoutErrors != 0 || a.CandidateSummary.HoldoutErrors != 0 {
		return fmt.Errorf("artifact: passed evolution requires zero holdout errors (baseline=%d, candidate=%d)", a.BaselineSummary.HoldoutErrors, a.CandidateSummary.HoldoutErrors)
	}
	if a.BaselineSummary.Total != a.CandidateSummary.Total || a.BaselineSummary.Completed != a.BaselineSummary.Total || a.CandidateSummary.Completed != a.CandidateSummary.Total {
		return errors.New("artifact: passed evolution requires complete and equal baseline and candidate evaluations")
	}
	for name, passed := range a.QualityGate.Checks {
		if !passed {
			return fmt.Errorf("artifact: qualityGate.checks[%q] must be true when evolution.stopReason=passed", name)
		}
	}
	return nil
}
