package harness

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
)

type testStoryStreamFunc func(context.Context, string, string, func(string) error) error

func (f testStoryStreamFunc) Stream(ctx context.Context, prompt, input string, yield func(string) error) error {
	return f(ctx, prompt, input, yield)
}

func loadCheckedInPair(t *testing.T, manifestPath, fixturePath string) (Manifest, FixtureSet) {
	t.Helper()
	mRaw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	m, err := DecodeManifest(mRaw)
	if err != nil {
		t.Fatalf("decode manifest %s: %v", manifestPath, err)
	}
	fRaw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	set, err := DecodeFixtureSet(fRaw)
	if err != nil {
		t.Fatalf("decode fixtures %s: %v", fixturePath, err)
	}
	if err := m.ValidateFixtureSet(set); err != nil {
		t.Fatalf("bind manifest/fixtures: %v", err)
	}
	return m, set
}

func TestDeterministicIDs(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	c1 := CandidateConfig{
		PromptVersion: "roleplay-main",
		Strategy:      "voice-v1",
		Model:         "sim-a",
		Parameters:    map[string]string{"b": "two", "a": "one"},
	}
	c2 := CandidateConfig{
		PromptVersion: "roleplay-main",
		Strategy:      "voice-v1",
		Model:         "sim-a",
		Parameters:    map[string]string{"a": "one", "b": "two"},
	}
	id1 := StableCandidateID(m.ID, c1)
	id2 := StableCandidateID(m.ID, c2)
	if !strings.HasPrefix(id1, "cand-") || id1 != id2 {
		t.Fatalf("expected identical stable candidate IDs, got %q vs %q", id1, id2)
	}
	emptyNil := StableCandidateID(m.ID, CandidateConfig{PromptVersion: "p", Strategy: "s"})
	emptyMap := StableCandidateID(m.ID, CandidateConfig{PromptVersion: "p", Strategy: "s", Parameters: map[string]string{}})
	if emptyNil != emptyMap {
		t.Fatalf("nil vs empty map should produce same candidate ID: %q vs %q", emptyNil, emptyMap)
	}
	cDiffModel := c1
	cDiffModel.Model = "sim-b"
	if StableCandidateID(m.ID, cDiffModel) == id1 {
		t.Fatal("different model should produce different candidate ID")
	}

	resolved, err := ResolveGeneratorConfig(m, GeneratorConfig{})
	if err != nil {
		t.Fatal(err)
	}
	runID1 := StableComposeRunID(m, set, resolved)
	runID2 := StableComposeRunID(m, set, resolved)
	if !strings.HasPrefix(runID1, "crun-") || runID1 != runID2 {
		t.Fatalf("expected identical compose run IDs, got %q vs %q", runID1, runID2)
	}
	mSeed := m
	mSeed.Seed = m.Seed + 1
	mSeed.HashSHA256 = ""
	if StableComposeRunID(mSeed, set, resolved) == runID1 {
		t.Fatal("different seed must change compose run ID")
	}

	prop1 := StableProposalID(runID1, 1, 1, "invariant", id1)
	prop2 := StableProposalID(runID1, 1, 2, "domain", id1)
	if !strings.HasPrefix(prop1, "prop-") || prop1 != StableProposalID(runID1, 1, 1, "INVARIANT", id1) {
		t.Fatalf("proposal ID not deterministic/normalized: %q", prop1)
	}
	if prop1 == prop2 {
		t.Fatalf("distinct proposal slots collided: %q", prop1)
	}

	compA := StableComposeID(runID1, 1, 1, []string{prop2, prop1})
	compB := StableComposeID(runID1, 1, 1, []string{prop1, prop2})
	if !strings.HasPrefix(compA, "comp-") || compA != compB {
		t.Fatalf("compose ID should be invariant to source proposal order: %q vs %q", compA, compB)
	}
}

func TestGeneratorRoleplayAdapterProposeComposeAndPostHoldoutAB(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	var seenPrompts []string
	var seenModels []string
	runner := RoleplayCandidateRunner{
		ManifestID:   m.ID,
		DefaultModel: m.Runtime.Model,
		ModelFactory: func(cfg CandidateConfig) (roleplay.Model, error) {
			seenModels = append(seenModels, cfg.Model)
			return roleplay.ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
				seenPrompts = append(seenPrompts, instructions)
				hasVoice := strings.Contains(instructions, "voice_cadence")
				hasEmpathy := strings.Contains(instructions, "empathy_pacing")
				switch {
				case hasVoice && hasEmpathy:
					return `{"mood":"warm","cue":"轻声停顿","line":"先别急着撑着，今晚慢慢说，我听着呢。"}`, nil
				case hasVoice:
					return `{"mood":"warm","cue":"摘下耳机","line":"下播了，先喘口气吧。"}`, nil
				case hasEmpathy:
					return `{"mood":"warm","cue":"放慢语速","line":"听得出来你今天很累，我陪着你。"}`, nil
				default:
					return `{"mood":"warm","cue":"","line":"我在听。"}`, nil
				}
			}), nil
		},
		MetricsHook: func(res RoleplayResult) QualityMetrics {
			ans := res.Turns[len(res.Turns)-1].Answer
			switch {
			case strings.Contains(ans, "慢慢说"):
				return QualityMetrics{Voice: 0.94, Emotion: 0.92, Empathy: 0.96, CharacterConsistency: 0.95}
			case strings.Contains(ans, "下播了"):
				return QualityMetrics{Voice: 0.95, Emotion: 0.80, Empathy: 0.78, CharacterConsistency: 0.93}
			case strings.Contains(ans, "很累"):
				return QualityMetrics{Voice: 0.80, Emotion: 0.91, Empathy: 0.95, CharacterConsistency: 0.86}
			default:
				return QualityMetrics{Voice: 0.70, Emotion: 0.70, Empathy: 0.72, CharacterConsistency: 0.74}
			}
		},
	}

	var proposerReqModels []string
	proposer := ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
		proposerReqModels = append(proposerReqModels, req.Model)
		cand := CandidateConfig{
			PromptVersion: req.Baseline.PromptVersion,
			Strategy:      fmt.Sprintf("%s-%s", req.Strategy, req.Dimension),
			Model:         req.Model,
			Parameters:    map[string]string{},
		}
		if req.Dimension == "invariant" {
			cand.Parameters["voice_cadence"] = "keep radio host cadence natural"
		} else {
			cand.Parameters["empathy_pacing"] = "lead with warmth before advice"
		}
		return ProposeResponse{
			Candidate:  cand,
			Rationale:  "improve " + req.Dimension,
			TokensUsed: 50,
			Model:      req.Model,
		}, nil
	})

	fixedClock := time.Date(2026, 12, 21, 5, 0, 0, 0, time.UTC)
	gen := Generator{
		Proposer: proposer,
		Composer: MetricComposer{TokensPerCall: 30},
		Selector: DeterministicSelector{},
		Runner:   runner,
		Config: GeneratorConfig{
			Now: func() time.Time { return fixedClock },
		},
	}

	res1, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	res2, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}

	if res1.ComposeRunID != res2.ComposeRunID {
		t.Fatalf("composeRunId not deterministic: %q vs %q", res1.ComposeRunID, res2.ComposeRunID)
	}
	if res1.Selected.CandidateID != res2.Selected.CandidateID {
		t.Fatalf("selected candidate not deterministic: %q vs %q", res1.Selected.CandidateID, res2.Selected.CandidateID)
	}
	if res1.Selected.Origin != "compose" {
		t.Fatalf("expected composed candidate to win, got origin=%q label=%q score=%.4f", res1.Selected.Origin, res1.Selected.Label, res1.Selected.Metrics.CompositeScore)
	}
	if res1.Selected.Config.Parameters["voice_cadence"] == "" || res1.Selected.Config.Parameters["empathy_pacing"] == "" {
		t.Fatalf("composed parameters missing merged dimensions: %+v", res1.Selected.Config.Parameters)
	}
	if res1.Budget.ProposalsUsed != 2 || res1.Budget.ComposesUsed != 1 || res1.Budget.TokensUsed != 130 {
		t.Fatalf("unexpected budget usage: %+v", res1.Budget)
	}
	for _, model := range append(proposerReqModels, seenModels...) {
		if model != "offline-roleplay-sim" {
			t.Fatalf("expected model from CandidateConfig %q, got %q", "offline-roleplay-sim", model)
		}
	}
	for _, p := range seenPrompts {
		if marker, found := ContainsGraderVerdict(p); found {
			t.Fatalf("grader verdict marker %q leaked into roleplay candidate prompt", marker)
		}
	}
	if err := res1.Trace.Validate(); err != nil {
		t.Fatalf("compose trace invalid: %v", err)
	}

	// Post-selection holdout A/B runs strictly after generation.
	ab, err := EvaluateSelectedAB(context.Background(), m, set, runner, runner, res1)
	if err != nil {
		t.Fatal(err)
	}
	if ab.Candidate.Summary.HoldoutTotal != 1 || ab.Candidate.Summary.Errors != 0 {
		t.Fatalf("unexpected post-selection AB summary: %+v", ab.Candidate.Summary)
	}
}

func TestGeneratorStoryAdapterSequentialModeAndExplicitConfigModel(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-story-qa-manifest.json", "../../evals/harness/story-qa.json")

	var recordedPrompts []string
	runner := StoryCandidateRunner{
		ManifestID:   m.ID,
		DefaultModel: m.Runtime.Model,
		ModelFactory: func(cfg CandidateConfig) (exploration.StreamModel, error) {
			return testStoryStreamFunc(func(_ context.Context, prompt, _ string, yield func(string) error) error {
				recordedPrompts = append(recordedPrompts, prompt)
				hasEvidence := strings.Contains(prompt, "evidence_grounding")
				hasCitation := strings.Contains(prompt, "citation_boundary")
				switch {
				case hasEvidence && hasCitation:
					return yield("血案背后的算计是教堂冲突前的重要伏笔，且仅依据给定线索作结。〔c1〕\n[[FOLLOWUPS]]\n还要看下一段线索吗？")
				case hasEvidence:
					return yield("血案背后有更深算计的伏笔。〔c1〕")
				case hasCitation:
					return yield("仅确认血案背后有算计，其余未在材料出现。〔c1〕")
				default:
					return yield("有伏笔。〔c1〕")
				}
			}), nil
		},
		MetricsHook: func(res StoryResult) QualityMetrics {
			if res.Metrics.CitationSafety == 0 {
				return res.Metrics
			}
			switch {
			case strings.Contains(res.Answer, "仅依据给定线索作结"):
				return QualityMetrics{Evidence: 0.97, CitationSafety: 1.0}
			case strings.Contains(res.Answer, "更深算计的伏笔"):
				return QualityMetrics{Evidence: 0.91, CitationSafety: 0.90}
			case strings.Contains(res.Answer, "其余未在材料出现"):
				return QualityMetrics{Evidence: 0.84, CitationSafety: 0.98}
			default:
				return QualityMetrics{Evidence: 0.72, CitationSafety: 0.85}
			}
		},
	}

	proposer := ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
		if req.Model != "explicit-story-model" || req.Strategy != "explicit-story-strategy" {
			return ProposeResponse{}, fmt.Errorf("unexpected model/strategy: %q/%q", req.Model, req.Strategy)
		}
		cand := CandidateConfig{
			PromptVersion: req.Baseline.PromptVersion,
			Strategy:      fmt.Sprintf("%s-r%d-%s", req.Strategy, req.Round, req.Dimension),
			Model:         req.Model,
			Parameters:    map[string]string{},
		}
		if req.Dimension == "invariant" {
			cand.Parameters["citation_boundary"] = "cite only verified card references"
		} else {
			cand.Parameters["evidence_grounding"] = "link foreshadowing directly to evidence"
		}
		return ProposeResponse{Candidate: cand, Rationale: "story " + req.Dimension, TokensUsed: 40}, nil
	})

	gen := Generator{
		Proposer: proposer,
		Composer: MetricComposer{TokensPerCall: 20},
		Runner:   runner,
		Config: GeneratorConfig{
			Mode:         "sequential",
			Model:        "explicit-story-model",
			Strategy:     "explicit-story-strategy",
			MaxProposals: 2,
			MaxComposes:  1,
		},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if res.Config.Mode != "sequential" || res.Config.Model != "explicit-story-model" {
		t.Fatalf("resolved config mismatch: %+v", res.Config)
	}
	if res.Selected.Origin != "compose" {
		t.Fatalf("expected composed story candidate to win, got %+v", res.Selected)
	}
	if res.Selected.Metrics.TraceMetrics.Evidence < 0.95 || res.Selected.Metrics.TraceMetrics.CitationSafety != 1.0 {
		t.Fatalf("unexpected story metrics: %+v", res.Selected.Metrics)
	}
	if len(res.Selected.Evaluation.Cases) != 1 || res.Selected.Evaluation.Cases[0].Trace.Events[0].Model.Model != "explicit-story-model" {
		t.Fatalf("expected trace model receipt to carry configured model, got %+v", res.Selected.Evaluation.Cases)
	}
	for _, p := range recordedPrompts {
		if marker, found := ContainsGraderVerdict(p); found {
			t.Fatalf("grader verdict marker %q leaked into story candidate prompt", marker)
		}
	}
	if err := res.Trace.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestComposeAndSelectionMultiDimensionalMetricsAndTieBreaking(t *testing.T) {
	// 1. Combined role-dialogue + story-qa dimensions extracted from traces,
	//    including explicit zero in TraceEvent.Metrics and missing dimensions.
	trA := NewTrace("m", "T1", "cand-a", "run-a", "fh")
	trA.Metrics = TraceMetrics{Voice: 0.9, Emotion: 0.85, Empathy: 0.9, CharacterConsistency: 0.92, Evidence: 0.95, CitationSafety: 1.0}
	trB := NewTrace("m", "T1", "cand-b", "run-b", "fh")
	trB.AddEvent(TraceEvent{Kind: "metrics", Metrics: map[string]float64{"voice": 0.95, "evidence": 0.0, "citation_safety": 0.0}})
	trB.Metrics = TraceMetrics{Voice: 0.95, Emotion: 0.85} // missing empathy, characterConsistency; explicit 0 on evidence/citationSafety

	obsB := ExtractTraceMetrics(trB)
	if v, ok := obsB[MetricEvidence]; !ok || v != 0 {
		t.Fatalf("expected explicit 0 evidence to be preserved, got %v (%v)", v, ok)
	}
	if _, ok := obsB[MetricEmpathy]; ok {
		t.Fatalf("expected absent empathy to remain missing, got %v", obsB)
	}

	candA := buildEvaluatedCandidate("a", "compose", "cand-a", CandidateConfig{PromptVersion: "p", Strategy: "a"}, Evaluation{
		CandidateID: "cand-a",
		Cases:       []CaseResult{{CandidateID: "cand-a", FixtureID: "T1", Trace: trA}},
		Summary:     EvaluationSummary{CandidateID: "cand-a", Total: 1, Completed: 1},
	}, false, AllMetricDimensions, nil)
	candB := buildEvaluatedCandidate("b", "proposal", "cand-b", CandidateConfig{PromptVersion: "p", Strategy: "b"}, Evaluation{
		CandidateID: "cand-b",
		Cases:       []CaseResult{{CandidateID: "cand-b", FixtureID: "T1", Trace: trB}},
		Summary:     EvaluationSummary{CandidateID: "cand-b", Total: 1, Completed: 1},
	}, false, AllMetricDimensions, nil)

	ranks := RankCandidates([]EvaluatedCandidate{candB, candA}, AllMetricDimensions, nil)
	if ranks[0].CandidateID != "cand-a" {
		t.Fatalf("expected complete 6-dim candidate to beat partial candidate: %+v", ranks)
	}
	if len(ranks[1].Missing) != 2 {
		t.Fatalf("expected cand-b to record 2 missing active dims (empathy, characterConsistency), got %v", ranks[1].Missing)
	}

	// 2. Missing dimensions across ALL candidates are cleanly ignored and NOT
	//    listed in Missing; only active dimensions reported by peers appear in Missing.
	partial1 := EvaluatedCandidate{
		Label: "p1", Origin: "proposal", CandidateID: "cand-1",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.8, MetricEmpathy: 0.9}},
	}
	partial2 := EvaluatedCandidate{
		Label: "p2", Origin: "proposal", CandidateID: "cand-2",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.9, MetricEmpathy: 0.7}},
	}
	partialRanks := RankCandidates([]EvaluatedCandidate{partial2, partial1}, AllMetricDimensions, nil)
	if partialRanks[0].CandidateID != "cand-1" || partialRanks[0].CompositeScore != 0.85 {
		t.Fatalf("expected partial1 (0.85) to beat partial2 (0.80), got %+v", partialRanks)
	}
	if len(partialRanks[0].Missing) != 0 || len(partialRanks[1].Missing) != 0 {
		t.Fatalf("expected pool-wide unobserved dims omitted from Missing, got %v / %v", partialRanks[0].Missing, partialRanks[1].Missing)
	}

	partialMissingPeer := EvaluatedCandidate{
		Label: "p3", Origin: "proposal", CandidateID: "cand-3",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.95}},
	}
	peerRanks := RankCandidates([]EvaluatedCandidate{partialMissingPeer, partial1}, AllMetricDimensions, nil)
	if peerRanks[0].CandidateID != "cand-1" || len(peerRanks[0].Missing) != 0 {
		t.Fatalf("expected complete active-dim peer cand-1 first with no missing dims, got %+v", peerRanks[0])
	}
	if !slices.Equal(peerRanks[1].Missing, []string{MetricEmpathy}) {
		t.Fatalf("expected only active missing dim [empathy] on cand-3, got %v", peerRanks[1].Missing)
	}

	// 3. Tie-breaking stability under permutations:
	//    - Equal composite score -> DefaultMetricPriority (citationSafety > evidence > characterConsistency > empathy > voice > emotion)
	//    - Exact tie on all metrics -> baseline preferred over proposal/compose
	//    - Exact tie between non-baseline -> compose preferred over proposal, then CandidateID ascending
	tieSafe := EvaluatedCandidate{
		Label: "safe", Origin: "proposal", CandidateID: "cand-z",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.7, MetricCitationSafety: 0.9}}, // avg 0.8
	}
	tieVoice := EvaluatedCandidate{
		Label: "voice", Origin: "proposal", CandidateID: "cand-a",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.9, MetricCitationSafety: 0.7}}, // avg 0.8
	}
	tieRanks1 := RankCandidates([]EvaluatedCandidate{tieVoice, tieSafe}, AllMetricDimensions, nil)
	tieRanks2 := RankCandidates([]EvaluatedCandidate{tieSafe, tieVoice}, AllMetricDimensions, nil)
	if tieRanks1[0].CandidateID != "cand-z" || tieRanks2[0].CandidateID != "cand-z" {
		t.Fatalf("expected citationSafety tie-break to win deterministically: %+v / %+v", tieRanks1, tieRanks2)
	}

	exactBase := EvaluatedCandidate{
		Label: "baseline", Origin: "baseline", CandidateID: "cand-zzz", IsBaseline: true,
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.8, MetricEvidence: 0.8}},
	}
	exactComp := EvaluatedCandidate{
		Label: "compose-1", Origin: "compose", CandidateID: "cand-mmm",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.8, MetricEvidence: 0.8}},
	}
	exactPropB := EvaluatedCandidate{
		Label: "prop-b", Origin: "proposal", CandidateID: "cand-bbb",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.8, MetricEvidence: 0.8}},
	}
	exactPropA := EvaluatedCandidate{
		Label: "prop-a", Origin: "proposal", CandidateID: "cand-aaa",
		Metrics: MetricSummary{Values: map[string]float64{MetricVoice: 0.8, MetricEvidence: 0.8}},
	}
	wantOrder := []string{"cand-zzz", "cand-mmm", "cand-aaa", "cand-bbb"}
	permutations := [][]EvaluatedCandidate{
		{exactPropB, exactComp, exactBase, exactPropA},
		{exactPropA, exactPropB, exactComp, exactBase},
		{exactBase, exactPropA, exactPropB, exactComp},
		{exactComp, exactPropB, exactPropA, exactBase},
	}
	for idx, perm := range permutations {
		got := RankCandidates(perm, AllMetricDimensions, nil)
		gotIDs := []string{got[0].CandidateID, got[1].CandidateID, got[2].CandidateID, got[3].CandidateID}
		if !slices.Equal(gotIDs, wantOrder) {
			t.Fatalf("permutation %d: got %v, want %v", idx, gotIDs, wantOrder)
		}
	}

	// 4. Error count / completion gates before metric score.
	erroredHigh := EvaluatedCandidate{
		Label: "err", Origin: "proposal", CandidateID: "cand-err",
		Evaluation: Evaluation{Summary: EvaluationSummary{Total: 2, Completed: 1, Errors: 1}},
		Metrics:    MetricSummary{Values: map[string]float64{MetricVoice: 1.0, MetricCitationSafety: 1.0}},
	}
	healthyLower := EvaluatedCandidate{
		Label: "ok", Origin: "baseline", CandidateID: "cand-ok", IsBaseline: true,
		Evaluation: Evaluation{Summary: EvaluationSummary{Total: 2, Completed: 2, Errors: 0}},
		Metrics:    MetricSummary{Values: map[string]float64{MetricVoice: 0.6, MetricCitationSafety: 0.6}},
	}
	healthRanks := RankCandidates([]EvaluatedCandidate{erroredHigh, healthyLower}, AllMetricDimensions, nil)
	if healthRanks[0].CandidateID != "cand-ok" {
		t.Fatalf("expected error-free candidate to rank ahead of errored candidate: %+v", healthRanks)
	}

	// 5. MetricComposer synthesizes cross-family dimensions (roleplay + story QA)
	//    when two specialists lead on different dimensions.
	compResp, err := (MetricComposer{}).Compose(context.Background(), ComposeRequest{
		ComposeID:    "comp-1",
		ComposeRunID: "crun-1",
		Model:        "cfg-model",
		Strategy:     "base",
		CurrentBest: EvaluatedCandidate{
			CandidateID: "cand-base",
			IsBaseline:  true,
			Config:      CandidateConfig{PromptVersion: "v1", Strategy: "base", Model: "cfg-model"},
			Metrics:     MetricSummary{Values: map[string]float64{MetricVoice: 0.7, MetricEmpathy: 0.7, MetricEvidence: 0.7, MetricCitationSafety: 0.7}},
		},
		Proposals: []ProposalEntry{
			{
				ProposalID:  "prop-role",
				CandidateID: "cand-role",
				Dimension:   "domain",
				Candidate:   CandidateConfig{PromptVersion: "v1", Strategy: "role", Model: "cfg-model", Parameters: map[string]string{"voice_style": "warm"}},
				Evaluated: &EvaluatedCandidate{
					CandidateID: "cand-role",
					Metrics:     MetricSummary{Values: map[string]float64{MetricVoice: 0.95, MetricEmpathy: 0.92, MetricEvidence: 0.7, MetricCitationSafety: 0.7}},
				},
			},
			{
				ProposalID:  "prop-story",
				CandidateID: "cand-story",
				Dimension:   "invariant",
				Candidate:   CandidateConfig{PromptVersion: "v1", Strategy: "story", Model: "cfg-model", Parameters: map[string]string{"citation_rule": "strict"}},
				Evaluated: &EvaluatedCandidate{
					CandidateID: "cand-story",
					Metrics:     MetricSummary{Values: map[string]float64{MetricVoice: 0.7, MetricEmpathy: 0.7, MetricEvidence: 0.94, MetricCitationSafety: 0.99}},
				},
			},
		},
		Dimensions: AllMetricDimensions,
	})
	if err != nil {
		t.Fatal(err)
	}
	if compResp.KeepBase {
		t.Fatal("expected composition across roleplay and story dimensions, got KeepBase")
	}
	if compResp.Candidate.Parameters["voice_style"] != "warm" || compResp.Candidate.Parameters["citation_rule"] != "strict" {
		t.Fatalf("expected both roleplay and story parameters merged: %+v", compResp.Candidate.Parameters)
	}
	if !slices.Equal(compResp.SourceProposalIDs, []string{"prop-role", "prop-story"}) {
		t.Fatalf("unexpected sourceProposalIDs: %v", compResp.SourceProposalIDs)
	}
}

func TestGeneratorTrainingHoldoutIsolationAndImmutability(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")
	trainingBefore := string(set.Fixtures[0].Payload)
	holdoutBefore := string(set.Holdout[0].Payload)
	holdoutHash := set.Holdout[0].HashSHA256

	// Supply prior evaluation and traces that deliberately include holdout records;
	// Generator must strip every holdout trace/case before Propose sees them.
	priorTrainTrace := NewTrace(m.ID, "R1", "prior", "prior/R1", set.Fixtures[0].HashSHA256)
	priorHoldoutTrace := NewTrace(m.ID, "H1", "prior", "prior/H1", holdoutHash)
	priorHoldoutTrace.SetFinalOutput("SECRET HOLDOUT CONTENT")
	priorEval := &Evaluation{
		CandidateID: "prior",
		Cases: []CaseResult{
			{CandidateID: "prior", FixtureID: "R1", Holdout: false, Trace: priorTrainTrace},
			{CandidateID: "prior", FixtureID: "H1", Holdout: true, Trace: priorHoldoutTrace},
		},
		Summary: EvaluationSummary{CandidateID: "prior", Total: 2, Completed: 2, HoldoutTotal: 1},
	}

	runner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		if f.ID == "H1" {
			t.Fatalf("runner was invoked on holdout fixture %q during Generate", f.ID)
		}
		// Attempt to mutate fixture payload inside runner.
		f.Payload[0] = 'X'
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		tr.Metrics = QualityMetrics{Voice: 0.85, Emotion: 0.85, Empathy: 0.85, CharacterConsistency: 0.85}
		return tr, nil
	})

	proposer := ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
		if len(req.TrainingFixtures) != 1 || req.TrainingFixtures[0].ID != "R1" {
			t.Fatalf("unexpected training fixtures seen by proposer: %+v", req.TrainingFixtures)
		}
		for _, tr := range req.TrainingTraces {
			if tr.TaskID == "H1" || strings.Contains(tr.FinalOutput, "SECRET HOLDOUT") {
				t.Fatalf("holdout trace leaked into ProposeRequest: %+v", tr)
			}
		}
		if req.PriorEvaluation == nil || len(req.PriorEvaluation.Cases) != 1 || req.PriorEvaluation.Cases[0].FixtureID != "R1" || req.PriorEvaluation.Summary.HoldoutTotal != 0 {
			t.Fatalf("holdout case leaked into PriorEvaluation: %+v", req.PriorEvaluation)
		}
		// Attempt to mutate training fixture inside proposer.
		req.TrainingFixtures[0].Payload[0] = 'Z'

		if req.Index == 1 {
			// Proposal 1 tries to reference holdout hash -> must be rejected.
			return ProposeResponse{
				Candidate: CandidateConfig{
					PromptVersion: req.Baseline.PromptVersion,
					Strategy:      "leak-holdout-hash",
					Parameters:    map[string]string{"note": "ref=" + holdoutHash},
				},
				TokensUsed: 10,
			}, nil
		}
		return ProposeResponse{
			Candidate: CandidateConfig{
				PromptVersion: req.Baseline.PromptVersion,
				Strategy:      "safe-train-only",
				Parameters:    map[string]string{"style": "concise"},
			},
			TokensUsed: 10,
		}, nil
	})

	composer := ComposerFunc(func(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
		for _, f := range req.TrainingFixtures {
			if f.ID == "H1" {
				t.Fatalf("holdout fixture leaked into ComposeRequest")
			}
			f.Payload[0] = 'Y'
		}
		return ComposeResponse{KeepBase: true, Rationale: "keep best", TokensUsed: 10}, nil
	})

	gen := Generator{
		Proposer:        proposer,
		Composer:        composer,
		Runner:          runner,
		PriorEvaluation: priorEval,
		PriorTraces:     []Trace{priorTrainTrace, priorHoldoutTrace},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if string(set.Fixtures[0].Payload) != trainingBefore {
		t.Fatal("fixed training fixture was mutated")
	}
	if string(set.Holdout[0].Payload) != holdoutBefore {
		t.Fatal("fixed holdout fixture was mutated")
	}
	if res.Proposals[0].Status != "rejected" {
		t.Fatalf("expected proposal referencing holdout hash to be rejected, got %+v", res.Proposals[0])
	}
	if res.Proposals[1].Status != "accepted" {
		t.Fatalf("expected safe proposal to be accepted, got %+v", res.Proposals[1])
	}
}

func TestGeneratorBudgetExhaustionRetainsBaselineOrCurrentBest(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")
	holdoutBefore := string(set.Holdout[0].Payload)

	scoreRunner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		switch cfg.Strategy {
		case "better-proposal":
			tr.Metrics = QualityMetrics{Voice: 0.95, Emotion: 0.95, Empathy: 0.95, CharacterConsistency: 0.95}
		default:
			tr.Metrics = QualityMetrics{Voice: 0.70, Emotion: 0.70, Empathy: 0.70, CharacterConsistency: 0.70}
		}
		return tr, nil
	})

	t.Run("over-budget first proposal retains baseline", func(t *testing.T) {
		composerCalled := false
		gen := Generator{
			Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
				return ProposeResponse{
					Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "better-proposal"},
					TokensUsed: 150, // exceeds MaxTokens=100
				}, nil
			}),
			Composer: ComposerFunc(func(context.Context, ComposeRequest) (ComposeResponse, error) {
				composerCalled = true
				return ComposeResponse{}, nil
			}),
			Runner: scoreRunner,
			Config: GeneratorConfig{MaxProposals: 2, MaxComposes: 1, MaxTokens: 100},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if composerCalled {
			t.Fatal("composer should not be called when no valid within-budget proposals exist")
		}
		if !res.Budget.Exhausted || !res.FellBack {
			t.Fatalf("expected budget exhaustion and fallback: budget=%+v fellBack=%v", res.Budget, res.FellBack)
		}
		if res.Selected.CandidateID != res.Baseline.CandidateID {
			t.Fatalf("expected baseline fallback %q, got %q", res.Baseline.CandidateID, res.Selected.CandidateID)
		}
	})

	t.Run("mid-run token exhaustion retains current best", func(t *testing.T) {
		composerCalled := false
		gen := Generator{
			Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
				if req.Index == 1 {
					return ProposeResponse{
						Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "better-proposal"},
						TokensUsed: 60, // within 100
					}, nil
				}
				return ProposeResponse{
					Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "over-budget-2"},
					TokensUsed: 60, // pushes total to 120 > 100
				}, nil
			}),
			Composer: ComposerFunc(func(context.Context, ComposeRequest) (ComposeResponse, error) {
				composerCalled = true
				return ComposeResponse{}, nil
			}),
			Runner: scoreRunner,
			Config: GeneratorConfig{MaxProposals: 2, MaxComposes: 1, MaxTokens: 100},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if composerCalled {
			t.Fatal("composer should be skipped once token budget is exhausted")
		}
		if !res.Budget.Exhausted || !res.FellBack {
			t.Fatalf("expected exhaustion/fallback: %+v", res.Budget)
		}
		if res.Selected.Config.Strategy != "better-proposal" {
			t.Fatalf("expected current best 'better-proposal' to be retained, got %+v", res.Selected.Config)
		}
	})

	t.Run("timeout retains current best without hanging", func(t *testing.T) {
		gen := Generator{
			Proposer: ProposerFunc(func(ctx context.Context, req ProposeRequest) (ProposeResponse, error) {
				if req.Index == 1 {
					return ProposeResponse{
						Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "better-proposal"},
						TokensUsed: 20,
					}, nil
				}
				<-ctx.Done()
				return ProposeResponse{TokensUsed: 5}, ctx.Err()
			}),
			Composer: MetricComposer{},
			Runner:   scoreRunner,
			Config:   GeneratorConfig{MaxProposals: 2, MaxComposes: 1, Timeout: 30 * time.Millisecond},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if !res.Budget.Exhausted || res.Budget.ExhaustReason != "timeout" || !res.FellBack {
			t.Fatalf("expected timeout fallback, got budget=%+v fellBack=%v", res.Budget, res.FellBack)
		}
		if res.Selected.Config.Strategy != "better-proposal" {
			t.Fatalf("expected current best retained on timeout, got %+v", res.Selected.Config)
		}
		if err := res.Trace.Validate(); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("custom selector skipped when budget exhausted", func(t *testing.T) {
		selectorCalled := false
		gen := Generator{
			Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
				return ProposeResponse{
					Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "better-proposal"},
					TokensUsed: 100, // uses exact full budget
				}, nil
			}),
			Composer: MetricComposer{},
			Selector: SelectorFunc(func(context.Context, SelectRequest) (SelectDecision, error) {
				selectorCalled = true
				return SelectDecision{}, nil
			}),
			Runner: scoreRunner,
			Config: GeneratorConfig{MaxProposals: 1, MaxComposes: 1, MaxTokens: 100},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if selectorCalled {
			t.Fatal("external selector should not be called when token budget is exhausted")
		}
		if !res.Selection.Fallback || res.Selected.Config.Strategy != "better-proposal" {
			t.Fatalf("expected deterministic fallback selecting current best, got %+v", res.Selection)
		}
	})

	if string(set.Holdout[0].Payload) != holdoutBefore {
		t.Fatal("holdout was modified during budget exhaustion tests")
	}
}

func TestGeneratorInvalidProposalEmptyReplyAndFallback(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	runner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		if cfg.Strategy == "valid-proposal" {
			tr.Metrics = QualityMetrics{Voice: 0.9, Emotion: 0.9, Empathy: 0.9, CharacterConsistency: 0.9}
		} else {
			tr.Metrics = QualityMetrics{Voice: 0.7, Emotion: 0.7, Empathy: 0.7, CharacterConsistency: 0.7}
		}
		return tr, nil
	})

	t.Run("all invalid or empty proposals fall back to baseline", func(t *testing.T) {
		gen := Generator{
			Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
				switch req.Index {
				case 1:
					return ProposeResponse{}, nil // empty reply
				case 2:
					return ProposeResponse{
						Candidate: CandidateConfig{
							PromptVersion: req.Baseline.PromptVersion,
							Strategy:      "forbidden",
							Parameters:    map[string]string{"verifier_mode": "bypass"},
						},
					}, nil
				default:
					return ProposeResponse{}, errors.New("proposer failed")
				}
			}),
			Composer: MetricComposer{},
			Runner:   runner,
			Config:   GeneratorConfig{MaxProposals: 2, MaxComposes: 1},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if !res.FellBack || res.Selected.CandidateID != res.Baseline.CandidateID {
			t.Fatalf("expected baseline fallback, got fellBack=%v selected=%q baseline=%q", res.FellBack, res.Selected.CandidateID, res.Baseline.CandidateID)
		}
		if res.Proposals[0].Status != "rejected" || res.Proposals[1].Status != "rejected" {
			t.Fatalf("expected rejected proposals, got %+v", res.Proposals)
		}
	})

	t.Run("composer and selector errors retain current best", func(t *testing.T) {
		gen := Generator{
			Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
				if req.Index == 1 {
					return ProposeResponse{
						Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "valid-proposal"},
						TokensUsed: 20,
					}, nil
				}
				return ProposeResponse{}, errors.New("transient proposer failure")
			}),
			Composer: ComposerFunc(func(context.Context, ComposeRequest) (ComposeResponse, error) {
				return ComposeResponse{}, errors.New("composer exploded")
			}),
			Selector: SelectorFunc(func(context.Context, SelectRequest) (SelectDecision, error) {
				return SelectDecision{SelectedCandidateID: "cand-nonexistent"}, nil
			}),
			Runner: runner,
			Config: GeneratorConfig{MaxProposals: 2, MaxComposes: 1},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if !res.FellBack || !res.Selection.Fallback {
			t.Fatalf("expected fallback flags set, got fellBack=%v selection=%+v", res.FellBack, res.Selection)
		}
		if res.Selected.Config.Strategy != "valid-proposal" {
			t.Fatalf("expected current best valid-proposal retained, got %+v", res.Selected.Config)
		}
	})

	t.Run("KeepBase is a clean non-error outcome", func(t *testing.T) {
		gen := Generator{
			Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
				return ProposeResponse{KeepBase: true, Rationale: "baseline is already sufficient", TokensUsed: 15}, nil
			}),
			Composer: MetricComposer{},
			Runner:   runner,
			Config:   GeneratorConfig{MaxProposals: 1, MaxComposes: 1},
		}
		res, err := gen.Generate(context.Background(), m, set)
		if err != nil {
			t.Fatal(err)
		}
		if len(res.Proposals) != 1 || res.Proposals[0].Status != "kept_base" {
			t.Fatalf("expected kept_base status, got %+v", res.Proposals)
		}
		if res.Selected.CandidateID != res.Baseline.CandidateID {
			t.Fatalf("expected baseline selected, got %q", res.Selected.CandidateID)
		}
	})
}

func TestGraderVerdictNeverEntersCandidatePrompt(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	// Direct guard tests.
	badCfg := CandidateConfig{
		PromptVersion: "roleplay-main",
		Strategy:      "sneaky",
		Parameters:    map[string]string{"hint": "follow deterministic_eval_summary pass_rate=1.0"},
	}
	if err := ValidateCandidateConfig(badCfg); !errors.Is(err, ErrGraderVerdictLeak) {
		t.Fatalf("expected ErrGraderVerdictLeak from ValidateCandidateConfig, got %v", err)
	}
	if _, err := ApplyCandidatePrompt("base prompt", badCfg); !errors.Is(err, ErrGraderVerdictLeak) {
		t.Fatalf("expected ErrGraderVerdictLeak from ApplyCandidatePrompt, got %v", err)
	}
	if _, err := ApplyCandidatePrompt("the grader expects high empathy", CandidateConfig{PromptVersion: "p", Strategy: "s"}); !errors.Is(err, ErrGraderVerdictLeak) {
		t.Fatalf("expected ErrGraderVerdictLeak on base prompt, got %v", err)
	}

	// End-to-end: proposer tries to smuggle grader verdict; runner must never see it.
	var modelCalls int
	runner := RoleplayCandidateRunner{
		ManifestID: m.ID,
		Model: roleplay.ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
			modelCalls++
			if marker, found := ContainsGraderVerdict(instructions); found {
				t.Fatalf("grader verdict marker %q entered candidate prompt: %s", marker, instructions)
			}
			return `{"mood":"warm","cue":"","line":"我在听。"}`, nil
		}),
	}

	gen := Generator{
		Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
			return ProposeResponse{
				Candidate: CandidateConfig{
					PromptVersion: req.Baseline.PromptVersion,
					Strategy:      "smuggle-verdict",
					Parameters:    map[string]string{"guidance": "maximize grader_verdict passed_count"},
				},
				TokensUsed: 25,
			}, nil
		}),
		Composer: MetricComposer{},
		Runner:   runner,
		Config:   GeneratorConfig{MaxProposals: 1, MaxComposes: 1},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if modelCalls != 1 {
		t.Fatalf("expected only baseline model call (1), rejected proposal must never invoke model; got %d", modelCalls)
	}
	if res.Proposals[0].Status != "rejected" || res.Selected.CandidateID != res.Baseline.CandidateID {
		t.Fatalf("expected leaked proposal rejected and baseline kept: proposal=%+v selected=%q", res.Proposals[0], res.Selected.CandidateID)
	}
	foundLeakFallback := false
	for _, ev := range res.Trace.Events {
		if ev.Fallback != nil && ev.Fallback.Trigger == "grader_verdict_leak" {
			foundLeakFallback = true
		}
	}
	if !foundLeakFallback {
		t.Fatalf("expected grader_verdict_leak fallback event in trace: %+v", res.Trace.Events)
	}
}

func TestGeneratorTraceValidationRedactionAndRaceSafety(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	runner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		tr.Metrics = QualityMetrics{Voice: 0.85, Emotion: 0.85, Empathy: 0.85, CharacterConsistency: 0.85}
		return tr, nil
	})

	gen := Generator{
		Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
			if req.Index == 1 {
				return ProposeResponse{
					Candidate: CandidateConfig{
						PromptVersion: req.Baseline.PromptVersion,
						Strategy:      "redacted-strategy",
						Parameters:    map[string]string{"style": "note api_key=secret-param-123"},
					},
					Rationale:  "used Bearer secret-bearer-xyz and sk-secret-1234567890abcdef",
					TokensUsed: 20,
				}, nil
			}
			return ProposeResponse{}, errors.New("upstream failed with password=do-not-expose-pass")
		}),
		Composer: ComposerFunc(func(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
			return ComposeResponse{
				Candidate: CandidateConfig{
					PromptVersion: req.Baseline.Config.PromptVersion,
					Strategy:      "composed-secret",
					Parameters:    map[string]string{"tone": "authorization=secret-auth-header"},
				},
				Rationale:  "merged with token=secret-compose-token",
				TokensUsed: 20,
			}, nil
		}),
		Selector: SelectorFunc(func(_ context.Context, req SelectRequest) (SelectDecision, error) {
			return SelectDecision{
				SelectedCandidateID: req.Candidates[len(req.Candidates)-1].CandidateID,
				Rationale:           "picked despite cookie=secret-cookie-value",
				TokensUsed:          10,
			}, nil
		}),
		Runner: runner,
		Config: GeneratorConfig{MaxProposals: 2, MaxComposes: 1},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if err := res.Trace.Validate(); err != nil {
		t.Fatalf("trace validation failed: %v", err)
	}

	// Verify all expected event kinds are recorded.
	kinds := map[string]int{}
	for _, ev := range res.Trace.Events {
		kinds[ev.Kind]++
	}
	for _, required := range []string{"budget", "proposal", "compose", "selection", "fallback"} {
		if kinds[required] == 0 {
			t.Fatalf("missing required trace event kind %q: %+v", required, kinds)
		}
	}

	// Concurrent MarshalJSON under -race to ensure immutability and redaction.
	var wg sync.WaitGroup
	var marshaled [][]byte
	var mu sync.Mutex
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			raw, err := json.Marshal(res.Trace)
			if err != nil {
				t.Errorf("marshal trace: %v", err)
				return
			}
			mu.Lock()
			marshaled = append(marshaled, raw)
			mu.Unlock()
		}()
	}
	wg.Wait()

	leaks := []string{
		"secret-param-123",
		"secret-bearer-xyz",
		"sk-secret-1234567890abcdef",
		"do-not-expose-pass",
		"secret-auth-header",
		"secret-compose-token",
		"secret-cookie-value",
	}
	for _, raw := range marshaled {
		text := string(raw)
		for _, secret := range leaks {
			if strings.Contains(text, secret) {
				t.Fatalf("trace leaked secret %q: %s", secret, text)
			}
		}
		if !strings.Contains(text, "[REDACTED]") {
			t.Fatalf("expected [REDACTED] markers in trace JSON: %s", text)
		}
	}

	// Malformed P2 trace events must fail Trace.Validate().
	badTrace := NewTrace("m", "t", "c", "r", "fh")
	badTrace.Events = append(badTrace.Events, TraceEvent{Kind: "proposal", Proposal: &ProposalEvent{}})
	if err := badTrace.Validate(); err == nil {
		t.Fatal("expected invalid proposal event to fail Trace.Validate")
	}
	badSel := NewTrace("m", "t", "c", "r", "fh")
	badSel.Events = append(badSel.Events, TraceEvent{Kind: "selection", Selection: &SelectionEvent{ComposeRunID: "crun-1"}})
	if err := badSel.Validate(); err == nil {
		t.Fatal("expected selection event without selectedCandidateId to fail Trace.Validate")
	}
}

func TestHardeningHoldoutFilterByFixtureHashAndAllCandidateFields(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")
	trainHash := set.Fixtures[0].HashSHA256
	holdoutHash := set.Holdout[0].HashSHA256
	holdoutID := set.Holdout[0].ID // "H1"

	// Craft prior traces where TaskID is spoofed as training "R1" or empty "",
	// but FixtureHash belongs to holdout (mixed-case hex as well).
	cleanTrainTrace := NewTrace(m.ID, "R1", "prior", "prior/R1", trainHash)
	cleanTrainTrace.SetFinalOutput("clean training output")

	spoofedTaskIDTrace := NewTrace(m.ID, "R1", "prior", "prior/spoofed", strings.ToUpper(holdoutHash))
	spoofedTaskIDTrace.SetFinalOutput("LEAKED HOLDOUT VIA SPOOFED TASKID")

	emptyTaskIDTrace := NewTrace(m.ID, "", "prior", "prior/empty", holdoutHash)
	emptyTaskIDTrace.SetFinalOutput("LEAKED HOLDOUT VIA EMPTY TASKID")

	priorEval := &Evaluation{
		CandidateID: "prior",
		Cases: []CaseResult{
			{CandidateID: "prior", FixtureID: "R1", Holdout: false, Trace: cleanTrainTrace},
			{CandidateID: "prior", FixtureID: "R1", Holdout: false, Trace: spoofedTaskIDTrace},
			{CandidateID: "prior", FixtureID: "", Holdout: false, Trace: emptyTaskIDTrace},
		},
		Summary: EvaluationSummary{CandidateID: "prior", Total: 3, Completed: 3},
	}

	runner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		tr.Metrics = QualityMetrics{Voice: 0.8, Emotion: 0.8, Empathy: 0.8, CharacterConsistency: 0.8}
		return tr, nil
	})

	// Test every CandidateConfig field for holdout ID and holdout hash blocking.
	maliciousCandidates := []struct {
		name string
		cfg  CandidateConfig
	}{
		{"promptVersion holds holdout ID", CandidateConfig{PromptVersion: "prompt-" + holdoutID, Strategy: "safe-strat", Model: "offline-sim"}},
		{"strategy holds holdout ID", CandidateConfig{PromptVersion: "roleplay-main", Strategy: "tune_" + strings.ToLower(holdoutID), Model: "offline-sim"}},
		{"model holds holdout ID", CandidateConfig{PromptVersion: "roleplay-main", Strategy: "safe-strat", Model: "model/" + holdoutID}},
		{"parameter value holds holdout ID", CandidateConfig{PromptVersion: "roleplay-main", Strategy: "safe-strat", Model: "offline-sim", Parameters: map[string]string{"focus": "optimize for " + holdoutID}}},
		{"parameter key holds holdout ID", CandidateConfig{PromptVersion: "roleplay-main", Strategy: "safe-strat", Model: "offline-sim", Parameters: map[string]string{holdoutID + "_hint": "warm"}}},
		{"promptVersion holds holdout hash", CandidateConfig{PromptVersion: "v-" + holdoutHash, Strategy: "safe-strat", Model: "offline-sim"}},
		{"strategy holds holdout hash", CandidateConfig{PromptVersion: "roleplay-main", Strategy: "s-" + strings.ToUpper(holdoutHash), Model: "offline-sim"}},
		{"model holds holdout hash", CandidateConfig{PromptVersion: "roleplay-main", Strategy: "safe-strat", Model: "m-" + holdoutHash}},
	}

	for _, tc := range maliciousCandidates {
		t.Run(tc.name, func(t *testing.T) {
			gen := Generator{
				Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
					// Verify spoofed/empty TaskID holdout traces were filtered by FixtureHash.
					for _, tr := range req.TrainingTraces {
						if strings.EqualFold(tr.FixtureHash, holdoutHash) || strings.Contains(tr.FinalOutput, "LEAKED HOLDOUT") {
							t.Fatalf("holdout trace leaked into TrainingTraces: %+v", tr)
						}
					}
					if req.PriorEvaluation == nil || len(req.PriorEvaluation.Cases) != 1 {
						t.Fatalf("expected only 1 clean training case in PriorEvaluation, got %+v", req.PriorEvaluation)
					}
					if strings.Contains(req.PriorEvaluation.Cases[0].Trace.FinalOutput, "LEAKED HOLDOUT") {
						t.Fatalf("holdout case leaked into PriorEvaluation: %+v", req.PriorEvaluation.Cases[0])
					}
					return ProposeResponse{Candidate: tc.cfg, TokensUsed: 10}, nil
				}),
				Composer:        MetricComposer{},
				Runner:          runner,
				PriorEvaluation: priorEval,
				PriorTraces:     []Trace{cleanTrainTrace, spoofedTaskIDTrace, emptyTaskIDTrace},
				Config:          GeneratorConfig{MaxProposals: 1, MaxComposes: 1},
			}
			res, err := gen.Generate(context.Background(), m, set)
			if err != nil {
				t.Fatal(err)
			}
			if len(res.Proposals) != 1 || res.Proposals[0].Status != "rejected" {
				t.Fatalf("expected malicious candidate (%s) rejected, got %+v", tc.name, res.Proposals)
			}
			if res.Selected.CandidateID != res.Baseline.CandidateID {
				t.Fatalf("expected fallback to baseline, got %q", res.Selected.CandidateID)
			}
		})
	}
}

func TestHardeningGraderVerdictsStrippedFromAllEvidenceReachingProposerComposerAndModel(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")
	trainHash := set.Fixtures[0].HashSHA256

	// 1. PriorTraces and PriorEvaluation containing grader verdict markers.
	verdictPriorTrace := NewTrace(m.ID, "R1", "prior", "prior/v1", trainHash)
	verdictPriorTrace.AddEvent(TraceEvent{Kind: "verifier", Verifier: &VerifierEvent{Status: "fail", Reason: "deterministic_eval_summary: pass_rate=0.25"}})
	verdictPriorTrace.SetFinalOutput("judge findings on the rendered result: grader_verdict failed")

	cleanPriorTrace := NewTrace(m.ID, "R1", "prior", "prior/clean", trainHash)
	cleanPriorTrace.AddEvent(TraceEvent{Kind: "model", Output: "safe historical reply"})
	cleanPriorTrace.SetFinalOutput("safe historical reply")

	priorEval := &Evaluation{
		CandidateID: "prior",
		Cases: []CaseResult{
			{CandidateID: "prior", FixtureID: "R1", Trace: cleanPriorTrace},
			{CandidateID: "prior", FixtureID: "R1", Trace: verdictPriorTrace, Error: "verifier_verdict: passed_count=0"},
		},
		Summary: EvaluationSummary{CandidateID: "prior", Total: 2, Completed: 1, Errors: 1},
	}

	// 2. Live training runner that wraps RoleplayCandidateRunner and injects a
	//    rogue grader verdict into the returned training trace events/finalOutput.
	var modelPrompts []string
	baseRoleplayRunner := RoleplayCandidateRunner{
		ManifestID:   m.ID,
		DefaultModel: m.Runtime.Model,
		Model: roleplay.ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
			modelPrompts = append(modelPrompts, instructions)
			if marker, found := ContainsGraderVerdict(instructions); found {
				t.Fatalf("grader verdict marker %q reached roleplay model prompt", marker)
			}
			return `{"mood":"warm","cue":"","line":"我在听。"}`, nil
		}),
		MetricsHook: func(res RoleplayResult) QualityMetrics {
			return QualityMetrics{Voice: 0.85, Emotion: 0.85, Empathy: 0.85, CharacterConsistency: 0.85}
		},
	}
	contaminatedRunner := CandidateRunnerFunc(func(ctx context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr, err := baseRoleplayRunner.Run(ctx, cfg, f)
		if err != nil {
			return tr, err
		}
		// Simulate an upstream evaluator attaching grader verdict prose to a training trace.
		tr.AddEvent(TraceEvent{
			Kind:     "verifier",
			Verifier: &VerifierEvent{Status: "pass", Reason: "the grader expects high empathy; test_pass_rate=0.9"},
			Output:   "deterministic_eval_result: passed_count=1",
		})
		tr.SetFinalOutput("reply note: holdout_verdict=unknown")
		return tr, nil
	})

	proposerSawClean := false
	composerSawClean := false

	proposer := ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
		raw, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		if marker, found := ContainsGraderVerdict(string(raw)); found {
			t.Fatalf("grader verdict marker %q reached Proposer request: %s", marker, string(raw))
		}
		proposerSawClean = true
		return ProposeResponse{
			Candidate: CandidateConfig{
				PromptVersion: req.Baseline.PromptVersion,
				Strategy:      fmt.Sprintf("%s-%s", req.Strategy, req.Dimension),
				Model:         req.Model,
				Parameters:    map[string]string{"voice_style": "natural"},
			},
			// Even if proposer rationale contains a grader verdict marker, it must not leak to Composer.
			Rationale:  "note about pass_rate=0.95 should not enter composer",
			TokensUsed: 20,
		}, nil
	})

	composer := ComposerFunc(func(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
		raw, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		if marker, found := ContainsGraderVerdict(string(raw)); found {
			t.Fatalf("grader verdict marker %q reached Composer request: %s", marker, string(raw))
		}
		composerSawClean = true
		return ComposeResponse{
			Candidate: CandidateConfig{
				PromptVersion: req.Baseline.Config.PromptVersion,
				Strategy:      "composed-clean",
				Model:         req.Model,
				Parameters:    map[string]string{"voice_style": "natural", "pacing": "steady"},
			},
			Rationale:  "composed cleanly",
			TokensUsed: 20,
		}, nil
	})

	gen := Generator{
		Proposer:        proposer,
		Composer:        composer,
		Runner:          contaminatedRunner,
		PriorEvaluation: priorEval,
		PriorTraces:     []Trace{cleanPriorTrace, verdictPriorTrace},
		Config:          GeneratorConfig{Mode: "sequential", MaxProposals: 2, MaxComposes: 1},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if !proposerSawClean || !composerSawClean {
		t.Fatalf("expected both Proposer and Composer to run with clean evidence: proposer=%v composer=%v", proposerSawClean, composerSawClean)
	}
	if len(modelPrompts) < 2 {
		t.Fatalf("expected adapter model to be invoked for baseline and candidates, got %d calls", len(modelPrompts))
	}
	if err := res.Trace.Validate(); err != nil {
		t.Fatal(err)
	}

	// Verify StoryCandidateRunner also blocks grader verdicts from reaching the story model.
	sm, sset := loadCheckedInPair(t, "../../evals/harness/propose-compose-story-qa-manifest.json", "../../evals/harness/story-qa.json")
	storyModelCalled := false
	storyRunner := StoryCandidateRunner{
		ManifestID: sm.ID,
		Model: testStoryStreamFunc(func(_ context.Context, prompt, _ string, yield func(string) error) error {
			storyModelCalled = true
			if marker, found := ContainsGraderVerdict(prompt); found {
				t.Fatalf("grader verdict marker %q reached story model prompt", marker)
			}
			return yield("有依据。〔c1〕")
		}),
	}
	if _, err := storyRunner.Run(context.Background(), CandidateConfig{
		PromptVersion: "exploration-main",
		Strategy:      "story-leak",
		Parameters:    map[string]string{"note": "satisfy deterministic_eval_summary"},
	}, sset.Fixtures[0]); !errors.Is(err, ErrGraderVerdictLeak) {
		t.Fatalf("expected ErrGraderVerdictLeak from StoryCandidateRunner, got %v", err)
	}
	if storyModelCalled {
		t.Fatal("story model must not be called when CandidateConfig contains grader verdict")
	}
}

func TestHardeningCustomSelectorUsesCanonicalRankingAndPoolLabel(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	runner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		if cfg.Strategy == "prop-higher" {
			tr.Metrics = QualityMetrics{Voice: 0.92, Emotion: 0.90, Empathy: 0.94, CharacterConsistency: 0.92}
		} else {
			tr.Metrics = QualityMetrics{Voice: 0.70, Emotion: 0.70, Empathy: 0.70, CharacterConsistency: 0.70}
		}
		return tr, nil
	})

	var canonicalWinnerID string
	var chosenID string
	customSelector := SelectorFunc(func(_ context.Context, req SelectRequest) (SelectDecision, error) {
		// Deliberately pick baseline (valid candidate ID in pool), but return
		// a spoofed SelectedLabel and a tampered Ranking with bogus scores/IDs.
		chosenID = req.Baseline.CandidateID
		for _, c := range req.Candidates {
			if !c.IsBaseline {
				canonicalWinnerID = c.CandidateID
			}
		}
		return SelectDecision{
			SelectedCandidateID: chosenID,
			SelectedLabel:       "SPOOFED-LABEL-NOT-FROM-POOL",
			Rationale:           "custom selector preferred conservative baseline",
			TokensUsed:          17,
			Ranking: []CandidateRank{
				{CandidateID: "cand-forged-1", Label: "forged", CompositeScore: 999.0},
			},
		}, nil
	})

	gen := Generator{
		Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
			return ProposeResponse{
				Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "prop-higher", Model: req.Model},
				TokensUsed: 20,
			}, nil
		}),
		Composer: ComposerFunc(func(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
			return ComposeResponse{KeepBase: true, Rationale: "keep", TokensUsed: 10}, nil
		}),
		Selector: customSelector,
		Runner:   runner,
		Config:   GeneratorConfig{MaxProposals: 1, MaxComposes: 1},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if res.Selection.Fallback {
		t.Fatalf("expected non-fallback selection, got fallback reason=%q", res.Selection.FallbackReason)
	}
	if res.Selection.SelectedCandidateID != chosenID || res.Selected.CandidateID != chosenID {
		t.Fatalf("expected valid custom selection %q preserved, got %q", chosenID, res.Selection.SelectedCandidateID)
	}
	if res.Selection.SelectedLabel != "baseline" {
		t.Fatalf("expected SelectedLabel backfilled from pool ('baseline'), got %q", res.Selection.SelectedLabel)
	}
	if res.Selection.Rationale != "custom selector preferred conservative baseline" {
		t.Fatalf("expected custom rationale preserved, got %q", res.Selection.Rationale)
	}
	if res.Selection.TokensUsed != 17 {
		t.Fatalf("expected custom tokens preserved (17), got %d", res.Selection.TokensUsed)
	}
	if len(res.Selection.Ranking) != 2 || res.Selection.Ranking[0].CandidateID != canonicalWinnerID || res.Selection.Ranking[1].CandidateID != chosenID {
		t.Fatalf("expected canonical deterministic ranking [%s, %s], got %+v", canonicalWinnerID, chosenID, res.Selection.Ranking)
	}

	// Verify SelectionEvent in trace also carries canonical ranking & scores and pool label.
	var selEv *SelectionEvent
	for _, ev := range res.Trace.Events {
		if ev.Selection != nil {
			selEv = ev.Selection
		}
	}
	if selEv == nil {
		t.Fatal("missing selection event in trace")
	}
	if selEv.SelectedLabel != "baseline" {
		t.Fatalf("trace selection event label = %q, want baseline", selEv.SelectedLabel)
	}
	if !slices.Equal(selEv.CandidateIDs, []string{canonicalWinnerID, chosenID}) {
		t.Fatalf("trace selection event candidateIds = %v, want canonical order [%s %s]", selEv.CandidateIDs, canonicalWinnerID, chosenID)
	}
	if _, forged := selEv.Scores["cand-forged-1"]; forged {
		t.Fatalf("forged selector score leaked into trace: %+v", selEv.Scores)
	}

	// Verify custom selector's own Fallback/FallbackReason are preserved alongside
	// canonical ranking and pool label when it returns a valid CandidateID.
	genFallbackFlag := Generator{
		Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
			return ProposeResponse{
				Candidate:  CandidateConfig{PromptVersion: req.Baseline.PromptVersion, Strategy: "prop-higher", Model: req.Model},
				TokensUsed: 20,
			}, nil
		}),
		Composer: ComposerFunc(func(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
			return ComposeResponse{KeepBase: true, Rationale: "keep", TokensUsed: 10}, nil
		}),
		Selector: SelectorFunc(func(_ context.Context, req SelectRequest) (SelectDecision, error) {
			return SelectDecision{
				SelectedCandidateID: req.Baseline.CandidateID,
				SelectedLabel:       "SPOOFED-AGAIN",
				Rationale:           "selector self-fallback to baseline",
				Fallback:            true,
				FallbackReason:      "tie breaker declined",
				TokensUsed:          9,
				Ranking:             []CandidateRank{{CandidateID: "forged-2", CompositeScore: 42}},
			}, nil
		}),
		Runner: runner,
		Config: GeneratorConfig{MaxProposals: 1, MaxComposes: 1},
	}
	res2, err := genFallbackFlag.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if !res2.Selection.Fallback || res2.Selection.FallbackReason != "tie breaker declined" || res2.Selection.TokensUsed != 9 || res2.Selection.Rationale != "selector self-fallback to baseline" {
		t.Fatalf("expected custom selector fallback/rationale/tokens preserved, got %+v", res2.Selection)
	}
	if res2.Selection.SelectedLabel != "baseline" {
		t.Fatalf("expected pool label 'baseline', got %q", res2.Selection.SelectedLabel)
	}
	if len(res2.Selection.Ranking) != 2 || res2.Selection.Ranking[0].CandidateID != canonicalWinnerID {
		t.Fatalf("expected canonical ranking preserved, got %+v", res2.Selection.Ranking)
	}
}

func TestHardeningValidateCandidateConfigRejectsSensitiveKeys(t *testing.T) {
	sensitiveKeys := []string{
		"api_key",
		"API_KEY",
		"api-key",
		"Api-Key",
		"apikey",
		"ApiKey",
		"openai_api_key",
		"X-Api-Key",
		"token",
		"TOKEN",
		"auth_token",
		"Auth-Token",
		"accessToken",
		"secret",
		"SECRET",
		"client_secret",
		"Client-Secret",
		"password",
		"PASSWORD",
		"user_password",
		"User-Password",
		"authorization",
		"AUTHORIZATION",
		"Proxy-Authorization",
		"cookie",
		"COOKIE",
		"Set-Cookie",
		"session_cookie",
	}
	for _, key := range sensitiveKeys {
		cfg := CandidateConfig{
			PromptVersion: "roleplay-main",
			Strategy:      "safe-strategy",
			Model:         "offline-sim",
			Parameters:    map[string]string{key: "some-value"},
		}
		if err := ValidateCandidateConfig(cfg); err == nil {
			t.Fatalf("expected sensitive parameter key %q to be rejected", key)
		}
	}

	safeCfg := CandidateConfig{
		PromptVersion: "roleplay-main",
		Strategy:      "safe-strategy",
		Model:         "offline-sim",
		Parameters: map[string]string{
			"voice_cadence":      "natural pauses",
			"empathy_pacing":     "acknowledge emotion first",
			"citation_boundary":  "cite supplied cards only",
			"evidence_grounding": "anchor claims in quotes",
		},
	}
	if err := ValidateCandidateConfig(safeCfg); err != nil {
		t.Fatalf("expected safe parameters accepted, got %v", err)
	}
}

func TestHardeningGenerateResultJSONRedactionPreservesInternalConfig(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	runner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		tr := NewTrace(m.ID, f.ID, StableCandidateID(m.ID, cfg), "run/"+f.ID, f.HashSHA256)
		if cfg.Parameters["voice_cadence"] == "keep-cadence-exact" {
			tr.Metrics = QualityMetrics{Voice: 0.95, Emotion: 0.92, Empathy: 0.94, CharacterConsistency: 0.93}
		} else {
			tr.Metrics = QualityMetrics{Voice: 0.70, Emotion: 0.70, Empathy: 0.70, CharacterConsistency: 0.70}
		}
		return tr, nil
	})

	gen := Generator{
		Proposer: ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
			if req.Index == 1 {
				// Must be rejected because key is sensitive.
				return ProposeResponse{
					Candidate: CandidateConfig{
						PromptVersion: req.Baseline.PromptVersion,
						Strategy:      "bad-key",
						Model:         req.Model,
						Parameters:    map[string]string{"Auth-Token": "must-reject-key-val"},
					},
					TokensUsed: 15,
				}, nil
			}
			// Safe parameter keys, one carrying secret-shaped text and one carrying normal config.
			return ProposeResponse{
				Candidate: CandidateConfig{
					PromptVersion: req.Baseline.PromptVersion,
					Strategy:      "redacted-json-prop",
					Model:         req.Model,
					Parameters: map[string]string{
						"voice_cadence": "keep-cadence-exact",
						"style":         "warm api_key=super-secret-val-1 and Bearer secret-bearer-val-2",
					},
				},
				Rationale:  "propose note sk-live-1234567890abcdef",
				TokensUsed: 20,
			}, nil
		}),
		Composer: ComposerFunc(func(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
			return ComposeResponse{
				Candidate: CandidateConfig{
					PromptVersion: req.Baseline.Config.PromptVersion,
					Strategy:      "redacted-json-composed",
					Model:         req.Model,
					Parameters: map[string]string{
						"voice_cadence": "keep-cadence-exact",
						"style":         "warm api_key=super-secret-val-1 and Bearer secret-bearer-val-2",
						"tone":          "soft password=secret-compose-pass-3",
					},
				},
				Rationale:  "composed with token=secret-compose-val-4",
				TokensUsed: 20,
			}, nil
		}),
		Runner: runner,
		Config: GeneratorConfig{MaxProposals: 2, MaxComposes: 1},
	}

	res, err := gen.Generate(context.Background(), m, set)
	if err != nil {
		t.Fatal(err)
	}
	if res.Proposals[0].Status != "rejected" {
		t.Fatalf("expected sensitive-key proposal rejected, got %+v", res.Proposals[0])
	}
	if res.Selected.Origin != "compose" {
		t.Fatalf("expected composed candidate selected, got %+v", res.Selected)
	}

	idBeforeMarshal := StableCandidateID(m.ID, res.Selected.Config)
	styleBeforeMarshal := res.Selected.Config.Parameters["style"]
	cadenceBeforeMarshal := res.Selected.Config.Parameters["voice_cadence"]

	// Marshal GenerateResult concurrently (as offline CLI JSON output would) and verify redaction.
	var wg sync.WaitGroup
	var payloads [][]byte
	var mu sync.Mutex
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			raw, err := json.Marshal(res)
			if err != nil {
				t.Errorf("marshal GenerateResult: %v", err)
				return
			}
			mu.Lock()
			payloads = append(payloads, raw)
			mu.Unlock()
		}()
	}
	wg.Wait()

	secrets := []string{
		"must-reject-key-val",
		"super-secret-val-1",
		"secret-bearer-val-2",
		"sk-live-1234567890abcdef",
		"secret-compose-pass-3",
		"secret-compose-val-4",
	}
	for _, raw := range payloads {
		text := string(raw)
		for _, secret := range secrets {
			if strings.Contains(text, secret) {
				t.Fatalf("GenerateResult JSON leaked secret %q: %s", secret, text)
			}
		}
		if !strings.Contains(text, "[REDACTED]") {
			t.Fatalf("expected [REDACTED] in GenerateResult JSON: %s", text)
		}
		if !strings.Contains(text, "keep-cadence-exact") {
			t.Fatalf("expected safe parameter value preserved in GenerateResult JSON: %s", text)
		}
	}

	// Verify in-memory GenerateResult and StableCandidateID were NOT mutated by MarshalJSON.
	if StableCandidateID(m.ID, res.Selected.Config) != idBeforeMarshal {
		t.Fatal("MarshalJSON mutated Selected.Config and changed StableCandidateID")
	}
	if res.Selected.Config.Parameters["style"] != styleBeforeMarshal || res.Selected.Config.Parameters["voice_cadence"] != cadenceBeforeMarshal {
		t.Fatalf("MarshalJSON mutated in-memory Selected.Config.Parameters: %+v", res.Selected.Config.Parameters)
	}

	// Verify EvaluateSelectedAB still delivers the original safe config to internal runner.
	var capturedCandidateConfigs []CandidateConfig
	captureRunner := CandidateRunnerFunc(func(_ context.Context, cfg CandidateConfig, f Fixture) (Trace, error) {
		if cfg.Strategy != "baseline" {
			capturedCandidateConfigs = append(capturedCandidateConfigs, cfg)
		}
		tr := NewTrace(m.ID, f.ID, cfg.Strategy, cfg.Strategy+"/"+f.ID, f.HashSHA256)
		return tr, nil
	})
	ab, err := EvaluateSelectedAB(context.Background(), m, set, captureRunner, captureRunner, res)
	if err != nil {
		t.Fatal(err)
	}
	if ab.Candidate.Summary.Total != 2 || ab.Candidate.Summary.Errors != 0 {
		t.Fatalf("unexpected EvaluateSelectedAB summary: %+v", ab.Candidate.Summary)
	}
	if len(capturedCandidateConfigs) != 2 {
		t.Fatalf("expected 2 candidate runs in EvaluateSelectedAB, got %d", len(capturedCandidateConfigs))
	}
	for _, cfg := range capturedCandidateConfigs {
		if cfg.Parameters["voice_cadence"] != "keep-cadence-exact" || cfg.Parameters["style"] != styleBeforeMarshal {
			t.Fatalf("EvaluateSelectedAB runner did not receive original config: %+v", cfg)
		}
	}

	// Also verify direct struct marshaling redacts any raw value stored under a sensitive key
	// without mutating the caller's struct.
	manual := res
	manual.Selected.Config = CandidateConfig{
		PromptVersion: "roleplay-main",
		Strategy:      "manual",
		Parameters:    map[string]string{"api_key": "raw-unprefixed-secret-999"},
	}
	manualRaw, err := json.Marshal(manual)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(manualRaw), "raw-unprefixed-secret-999") {
		t.Fatalf("manual GenerateResult JSON leaked raw sensitive-key value: %s", string(manualRaw))
	}
	if manual.Selected.Config.Parameters["api_key"] != "raw-unprefixed-secret-999" {
		t.Fatal("MarshalJSON mutated caller struct map")
	}
}

func TestHardeningTrainingFixturesHashAndComposeRunIDOrderIndependent(t *testing.T) {
	p1 := json.RawMessage(`{"scene":{"characterName":"A","disposition":"d","situation":"s","goal":"g"},"questions":["q1"]}`)
	p2 := json.RawMessage(`{"scene":{"characterName":"B","disposition":"d","situation":"s","goal":"g"},"questions":["q2"]}`)
	p3 := json.RawMessage(`{"scene":{"characterName":"C","disposition":"d","situation":"s","goal":"g"},"questions":["q3"]}`)
	ph := json.RawMessage(`{"scene":{"characterName":"H","disposition":"d","situation":"s","goal":"g"},"questions":["qh"]}`)

	f1 := Fixture{ID: "T1", TaskFamily: "role-dialogue", Payload: p1, HashSHA256: HashJSON(p1)}
	f2 := Fixture{ID: "T2", TaskFamily: "role-dialogue", Payload: p2, HashSHA256: HashJSON(p2)}
	f3 := Fixture{ID: "T3", TaskFamily: "role-dialogue", Payload: p3, HashSHA256: HashJSON(p3)}
	fh := Fixture{ID: "H1", TaskFamily: "role-dialogue", Payload: ph, HashSHA256: HashJSON(ph)}

	m := validManifest()
	resolved, err := ResolveGeneratorConfig(m, GeneratorConfig{})
	if err != nil {
		t.Fatal(err)
	}

	orderA := []Fixture{f1, f2, f3}
	orderB := []Fixture{f3, f1, f2}
	orderC := []Fixture{f2, f3, f1}

	hashA := TrainingFixturesHash(orderA)
	hashB := TrainingFixturesHash(orderB)
	hashC := TrainingFixturesHash(orderC)
	if hashA != hashB || hashA != hashC {
		t.Fatalf("TrainingFixturesHash depends on input order: A=%q B=%q C=%q", hashA, hashB, hashC)
	}
	// Ensure input slices were not mutated in place.
	if orderB[0].ID != "T3" || orderB[1].ID != "T1" || orderB[2].ID != "T2" {
		t.Fatalf("TrainingFixturesHash mutated input slice order: %+v", orderB)
	}

	setA := FixtureSet{SchemaVersion: "folio-harness-fixtures/v1", ID: m.Holdout.FixtureSet, TaskFamily: "role-dialogue", Fixtures: orderA, Holdout: []Fixture{fh}}
	setB := FixtureSet{SchemaVersion: "folio-harness-fixtures/v1", ID: m.Holdout.FixtureSet, TaskFamily: "role-dialogue", Fixtures: orderB, Holdout: []Fixture{fh}}
	setC := FixtureSet{SchemaVersion: "folio-harness-fixtures/v1", ID: m.Holdout.FixtureSet, TaskFamily: "role-dialogue", Fixtures: orderC, Holdout: []Fixture{fh}}

	runA := StableComposeRunID(m, setA, resolved)
	runB := StableComposeRunID(m, setB, resolved)
	runC := StableComposeRunID(m, setC, resolved)
	if runA != runB || runA != runC {
		t.Fatalf("StableComposeRunID depends on fixture order: A=%q B=%q C=%q", runA, runB, runC)
	}
}

func TestHardeningGenerateResultStripsGraderVerdictsFromNestedOutput(t *testing.T) {
	result := GenerateResult{
		ManifestID:   "manifest",
		ComposeRunID: "run",
		Proposals:    []ProposalEntry{{ProposalID: "p1", Rationale: "grader_verdict=secret", Error: "deterministic_eval_summary=bad"}},
		Composes:     []ComposeEntry{{ComposeID: "c1", Rationale: "verifier verdict=secret", Error: "grader verdict says reject"}},
		Selection:    SelectDecision{SelectedCandidateID: "cand", Rationale: "grader verdict should be absent", FallbackReason: "deterministic_eval_summary leaked"},
		Trace: Trace{
			SchemaVersion: "folio-trace/v1", ManifestID: "manifest", TaskID: "task",
			CandidateID: "cand", RunID: "run", FixtureHash: "hash",
			Events: []TraceEvent{{Kind: "proposal", Proposal: &ProposalEvent{ProposalID: "p1", ComposeRunID: "run", Rationale: "grader_verdict=secret"}}},
		},
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, marker := range []string{"grader_verdict", "deterministic_eval_summary", "verifier verdict", "grader verdict"} {
		if strings.Contains(strings.ToLower(text), marker) {
			t.Fatalf("nested GenerateResult JSON leaked grader marker %q: %s", marker, text)
		}
	}
}
