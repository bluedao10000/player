package harness

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func makeTestStoryEvolutionFixtureSet(t *testing.T) (Manifest, FixtureSet) {
	t.Helper()
	makeFixture := func(id, question, cardID, cardText string) Fixture {
		sc := StoryCase{
			ID:       id,
			Work:     "红楼梦",
			Title:    "红楼梦",
			Edition:  "庚辰本",
			Chapter:  "第三回",
			Question: question,
			Cards: []StoryCard{
				{ID: cardID, Text: cardText, Title: "第三回原文"},
			},
		}
		raw, err := json.Marshal(sc)
		if err != nil {
			t.Fatalf("marshal story case %s: %v", id, err)
		}
		return Fixture{
			ID:         id,
			TaskFamily: "story-qa",
			Payload:    raw,
			HashSHA256: HashJSON(raw),
		}
	}

	train := makeFixture("SQ-TRAIN-1", "黛玉初进贾府时为何步步留心？", "card-train-1", "黛玉常听得母亲说过，他外祖母家与别家不同，因此步步留心，时时在意。")
	holdout := makeFixture("SQ-HOLD-1", "贾母见黛玉后有何反应？", "card-hold-1", "贾母一把搂入怀中，心肝儿肉叫着大哭起来。")
	set := FixtureSet{
		SchemaVersion: "folio-harness-fixtures/v1",
		ID:            "story-qa-v1",
		TaskFamily:    "story-qa",
		Fixtures:      []Fixture{train},
		Holdout:       []Fixture{holdout},
	}
	if err := set.Validate(); err != nil {
		t.Fatalf("invalid story fixture set: %v", err)
	}
	bundleHash := strings.Repeat("b", 64)
	m := Manifest{
		SchemaVersion: "folio-harness/v1",
		ID:            "manifest-story-evo",
		Parent:        "root",
		TaskFamily:    "story-qa",
		PromptBundle:  BundleRef{ID: "story-main", Version: "1.0.0", SHA256: bundleHash},
		PolicyBundle:  BundleRef{ID: "story-policy", Version: "1.0.0", SHA256: bundleHash},
		Runtime:       RuntimeLock{Language: "go", Version: "1.25", Model: "staging/story-model", Offline: true},
		EvalSuite:     SuiteRef{ID: "story-qa-v1", Version: "1.0.0"},
		Seed:          7,
		Holdout:       HoldoutRef{FixtureSet: "story-qa-v1", IDs: []string{holdout.ID}},
		Budget:        Budget{MaxCases: 10, MaxTokens: 50000, TimeoutSeconds: 60},
		Candidate: CandidateConfig{
			PromptVersion: "story-main",
			Strategy:      "story-seed",
			Model:         "staging/story-model",
			Parameters:    map[string]string{"answer_style": "concise"},
		},
	}
	m.HashSHA256 = m.Hash()
	if err := m.ValidateFixtureSet(set); err != nil {
		t.Fatalf("invalid story manifest: %v", err)
	}
	return m, set
}

func TestStagingEvolutionValidationAndLegacyCompatibility(t *testing.T) {
	mV2, setV2 := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天心里堵得慌。"}, []string{"我只想静静，别问了。"})
	mV1, setV1 := makeTestRoleplayFixtureSet(t, "role-dialogue-v1-compat", []string{"今天心里堵得慌。"}, []string{"我只想静静，别问了。"})

	noopProvider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			if strings.Contains(req.Input, "先坐下缓口气") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.90,"emotion":0.88,"empathy":0.92,"characterConsistency":0.90,"liveliness":0.89}`, TTFTMs: 50, TotalMs: 120}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.78,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 50, TotalMs: 120}, nil
		}
		if strings.Contains(req.System, "specific_grounded") {
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻放茶盏","line":"先坐下缓口气，我就在这儿陪着你。"}`, TTFTMs: 40, TotalMs: 100}, nil
		}
		return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"我知道了。"}`, TTFTMs: 50, TotalMs: 110}, nil
	})

	// Invalid round counts fail closed.
	for _, badRounds := range []int{-1, 4, 10} {
		if _, err := EvaluateStaging(context.Background(), mV2, setV2, noopProvider, StagingEvalOptions{EvolutionRounds: badRounds}); err == nil {
			t.Fatalf("expected fail-closed error for EvolutionRounds=%d", badRounds)
		}
	}

	// Non-v2 role-dialogue fails closed when EvolutionRounds > 0.
	if _, err := EvaluateStaging(context.Background(), mV1, setV1, noopProvider, StagingEvalOptions{EvolutionRounds: 2}); err == nil {
		t.Fatal("expected fail-closed error for EvolutionRounds=2 on role-dialogue v1")
	}

	// EvolutionRounds == 0 preserves legacy behavior: no evolution field, no evolutionPassed check.
	legacy, err := EvaluateStaging(context.Background(), mV2, setV2, noopProvider, StagingEvalOptions{
		EvolutionRounds: 0,
		Now:             func() time.Time { return time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatalf("legacy EvaluateStaging failed: %v", err)
	}
	if legacy.TraceSummary.Evolution != nil {
		t.Fatalf("legacy run must not populate traceSummary.evolution: %+v", legacy.TraceSummary.Evolution)
	}
	if _, exists := legacy.QualityGate.Checks["evolutionPassed"]; exists {
		t.Fatalf("legacy run must not emit evolutionPassed check: %+v", legacy.QualityGate.Checks)
	}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatalf("marshal legacy artifact: %v", err)
	}
	if strings.Contains(string(raw), `"evolution"`) {
		t.Fatalf("legacy artifact JSON must omit evolution field: %s", string(raw))
	}
}

func TestStagingEvolutionRoleDialogueV2AutoFailThenSucceed(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天项目砸了，心里堵得慌。"}, []string{"别劝我了，我只想静静。"})

	var candidatePrompts []string
	holdoutCalls := map[string]int{}

	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			switch {
			case strings.Contains(req.Input, "TAG_R3_PASS"):
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.86,"emotion":0.85,"empathy":0.93,"characterConsistency":0.88,"liveliness":0.89}`, TTFTMs: 40, TotalMs: 90}, nil
			case strings.Contains(req.Input, "TAG_R2_LIVELY_DROP"):
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.85,"emotion":0.84,"empathy":0.91,"characterConsistency":0.87,"liveliness":0.76}`, TTFTMs: 40, TotalMs: 90}, nil
			case strings.Contains(req.Input, "TAG_R1_EMPATHY_FLAT"):
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.85,"emotion":0.84,"empathy":0.80,"characterConsistency":0.86,"liveliness":0.85}`, TTFTMs: 40, TotalMs: 90}, nil
			default: // baseline
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.82,"emotion":0.82,"empathy":0.80,"characterConsistency":0.84,"liveliness":0.82}`, TTFTMs: 45, TotalMs: 100}, nil
			}
		}

		if req.CaseID == "RD-HOLD-1" {
			holdoutCalls[req.CandidateID]++
		}

		if strings.Contains(req.System, "Offline Candidate Strategy:") {
			if req.CaseID == "RD-TRAIN-1" {
				candidatePrompts = append(candidatePrompts, req.System)
			}
			hasEmpathy := strings.Contains(req.System, "empathy_focus:")
			hasLiveliness := strings.Contains(req.System, "liveliness_focus:")
			switch {
			case hasEmpathy && hasLiveliness:
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"替你添了半盏温茶","line":"TAG_R3_PASS 先歇一歇，不提那些大道理，我陪你把这口气顺过来。"}`, TTFTMs: 35, TotalMs: 85}, nil
			case hasEmpathy:
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻叹一声","line":"TAG_R2_LIVELY_DROP 委屈先放这儿，我不催你。"}`, TTFTMs: 35, TotalMs: 85}, nil
			default:
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"抬头看窗外","line":"TAG_R1_EMPATHY_FLAT 事情总会过去的。"}`, TTFTMs: 35, TotalMs: 85}, nil
			}
		}
		return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"我知道了。"}`, TTFTMs: 45, TotalMs: 100}, nil
	})

	artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
		EvolutionRounds: 3,
		Now:             func() time.Time { return time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatalf("EvaluateStaging failed: %v", err)
	}
	if err := VerifyArtifact(artifact); err != nil {
		t.Fatalf("VerifyArtifact failed: %v", err)
	}
	if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
		t.Fatalf("expected PASS/PASS, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
	}
	if !artifact.QualityGate.Checks["evolutionPassed"] {
		t.Fatalf("expected evolutionPassed=true, got %+v", artifact.QualityGate.Checks)
	}

	evo := artifact.TraceSummary.Evolution
	if evo == nil {
		t.Fatal("expected traceSummary.evolution to be populated")
	}
	if evo.MaxRounds != 3 || evo.StopReason != EvolutionStopPassed || len(evo.Rounds) != 3 {
		t.Fatalf("unexpected evolution summary: %+v", evo)
	}
	if evo.Rounds[0].Round != 1 || evo.Rounds[0].Focus != "seed" || evo.Rounds[0].ParentCandidateID != "" {
		t.Fatalf("unexpected round 1: %+v", evo.Rounds[0])
	}
	if len(evo.Rounds[0].Blockers) != 1 || evo.Rounds[0].Blockers[0] != MetricEmpathy {
		t.Fatalf("expected round 1 blocker [empathy], got %v", evo.Rounds[0].Blockers)
	}
	if evo.Rounds[1].Round != 2 || evo.Rounds[1].Focus != MetricEmpathy || evo.Rounds[1].ParentCandidateID != evo.Rounds[0].CandidateID {
		t.Fatalf("unexpected round 2: %+v", evo.Rounds[1])
	}
	if len(evo.Rounds[1].Blockers) != 1 || evo.Rounds[1].Blockers[0] != MetricLiveliness {
		t.Fatalf("expected round 2 blocker [liveliness], got %v", evo.Rounds[1].Blockers)
	}
	if evo.Rounds[2].Round != 3 || evo.Rounds[2].Focus != MetricLiveliness || evo.Rounds[2].ParentCandidateID != evo.Rounds[1].CandidateID {
		t.Fatalf("unexpected round 3: %+v", evo.Rounds[2])
	}
	if len(evo.Rounds[2].Blockers) != 0 {
		t.Fatalf("expected round 3 no blockers, got %v", evo.Rounds[2].Blockers)
	}
	if evo.Rounds[2].CandidateID != artifact.SelectedCandidateID {
		t.Fatalf("final round candidateId %q != selectedCandidateId %q", evo.Rounds[2].CandidateID, artifact.SelectedCandidateID)
	}

	// Verify parameters genuinely changed across rounds and actual prompts changed.
	if len(candidatePrompts) != 3 {
		t.Fatalf("expected 3 training prompts sent to provider, got %d", len(candidatePrompts))
	}
	if candidatePrompts[0] == candidatePrompts[1] || candidatePrompts[1] == candidatePrompts[2] || candidatePrompts[0] == candidatePrompts[2] {
		t.Fatal("expected distinct system prompts across rounds 1, 2, 3")
	}
	if artifact.CandidateConfig.Parameters["empathy_focus"] == "" || artifact.CandidateConfig.Parameters["liveliness_focus"] == "" {
		t.Fatalf("expected final candidateConfig.Parameters to carry both empathy_focus and liveliness_focus: %+v", artifact.CandidateConfig.Parameters)
	}

	// Holdout must run ONCE for baseline and ONCE for final candidate only.
	if len(holdoutCalls) != 2 || holdoutCalls[artifact.BaselineCandidateID] != 1 || holdoutCalls[artifact.SelectedCandidateID] != 1 {
		t.Fatalf("expected holdout called once per side (baseline + final), got %+v", holdoutCalls)
	}

	// Verify exact JSON protocol keys.
	raw, err := json.Marshal(artifact)
	if err != nil {
		t.Fatalf("marshal artifact: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal raw artifact: %v", err)
	}
	ts := doc["traceSummary"].(map[string]any)
	evObj := ts["evolution"].(map[string]any)
	if int(evObj["maxRounds"].(float64)) != 3 || evObj["stopReason"].(string) != "passed" {
		t.Fatalf("unexpected JSON evolution header: %+v", evObj)
	}
	rawRounds := evObj["rounds"].([]any)
	r0 := rawRounds[0].(map[string]any)
	if _, hasParent := r0["parentCandidateId"]; hasParent {
		t.Fatalf("round 1 JSON must omit parentCandidateId: %+v", r0)
	}
	r2 := rawRounds[2].(map[string]any)
	if _, hasBlockers := r2["blockers"]; hasBlockers {
		t.Fatalf("passing round JSON must omit empty blockers: %+v", r2)
	}
}

func TestStagingEvolutionStoryQAAutoFailThenSucceed(t *testing.T) {
	m, set := makeTestStoryEvolutionFixtureSet(t)

	var seenPrompts []string
	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, onDelta func(string) error) (StagingCompletionResponse, error) {
		isCand := strings.Contains(req.System, "Offline Candidate Strategy:")
		if isCand && req.CaseID == "SQ-TRAIN-1" {
			seenPrompts = append(seenPrompts, req.System)
		}
		var text string
		switch {
		case isCand && strings.Contains(req.System, "citation_focus:"):
			if req.CaseID == "SQ-HOLD-1" {
				text = "贾母见黛玉后一把搂入怀中大哭 [c1]。"
			} else {
				text = "黛玉因听母亲说过外祖母家与别家不同，所以步步留心、时时在意 [c1]。"
			}
		case isCand:
			// Round 1 seed: cites valid card, hook will score citationSafety lower than baseline.
			text = "SEED_LOW_CITATION 黛玉步步留心 [c1]。"
		default:
			if req.CaseID == "SQ-HOLD-1" {
				text = "BASE_STORY 贾母搂住黛玉大哭 [c1]。"
			} else {
				text = "BASE_STORY 黛玉步步留心 [c1]。"
			}
		}
		if onDelta != nil {
			if err := onDelta(text); err != nil {
				return StagingCompletionResponse{}, err
			}
		}
		return StagingCompletionResponse{Model: req.Model, Text: text, TTFTMs: 30, TotalMs: 70}, nil
	})

	artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
		EvolutionRounds: 3,
		StoryMetricsHook: func(res StoryResult) QualityMetrics {
			switch {
			case strings.Contains(res.Answer, "SEED_LOW_CITATION"):
				return QualityMetrics{Evidence: 0.85, CitationSafety: 0.72}
			case strings.Contains(res.Answer, "BASE_STORY"):
				return QualityMetrics{Evidence: 0.80, CitationSafety: 0.82}
			default:
				return QualityMetrics{Evidence: 0.90, CitationSafety: 0.92}
			}
		},
		Now: func() time.Time { return time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatalf("story-qa evolution failed: %v", err)
	}
	if err := VerifyArtifact(artifact); err != nil {
		t.Fatalf("VerifyArtifact failed: %v", err)
	}
	if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
		t.Fatalf("expected PASS/PASS, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
	}
	evo := artifact.TraceSummary.Evolution
	if evo == nil || evo.StopReason != EvolutionStopPassed || len(evo.Rounds) != 2 {
		t.Fatalf("unexpected story-qa evolution: %+v", evo)
	}
	if evo.Rounds[1].Focus != MetricCitationSafety {
		t.Fatalf("expected round 2 focus=%q, got %q", MetricCitationSafety, evo.Rounds[1].Focus)
	}
	if len(seenPrompts) != 2 || seenPrompts[0] == seenPrompts[1] {
		t.Fatalf("expected 2 distinct story-qa training prompts, got %d", len(seenPrompts))
	}
	// Story QA must only add citation/evidence params, never roleplay params.
	for k := range artifact.CandidateConfig.Parameters {
		if strings.Contains(k, "empathy") || strings.Contains(k, "liveliness") || strings.Contains(k, "voice") {
			t.Fatalf("story-qa must not inject roleplay parameter %q", k)
		}
	}
}

func TestStagingEvolutionDifferentFailuresProduceDifferentPrompts(t *testing.T) {
	// Role-dialogue-v2: failing each of the 5 dimensions produces distinct focus & prompt.
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天有点累。"}, []string{"早点歇吧。"})
	dims := []string{MetricEmpathy, MetricLiveliness, MetricVoice, MetricEmotion, MetricCharacterConsistency}
	seenPromptsByDim := map[string]string{}

	for _, failDim := range dims {
		var round2Prompt string
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if strings.Contains(req.Input, "CAND_R1") {
					scores := map[string]float64{
						MetricVoice:                0.85,
						MetricEmotion:              0.85,
						MetricEmpathy:              0.88,
						MetricCharacterConsistency: 0.85,
						MetricLiveliness:           0.85,
					}
					if failDim == MetricEmpathy {
						scores[MetricEmpathy] = 0.80 // flat empathy fails strict improvement
					} else {
						scores[failDim] = 0.72 // regressed below baseline 0.80
					}
					raw, _ := json.Marshal(scores)
					return StagingCompletionResponse{Model: req.Model, Text: string(raw), TTFTMs: 20, TotalMs: 50}, nil
				}
				if strings.Contains(req.Input, "CAND_R2") {
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.88,"emotion":0.88,"empathy":0.92,"characterConsistency":0.88,"liveliness":0.88}`, TTFTMs: 20, TotalMs: 50}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 50}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				if strings.Contains(req.System, "_focus:") {
					if req.CaseID == "RD-TRAIN-1" {
						round2Prompt = req.System
					}
					return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻点烛火","line":"CAND_R2 歇一歇吧。"}`, TTFTMs: 20, TotalMs: 50}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"垂眸","line":"CAND_R1 嗯。"}`, TTFTMs: 20, TotalMs: 50}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 50}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 2})
		if err != nil {
			t.Fatalf("failDim=%s: EvaluateStaging error: %v", failDim, err)
		}
		if art.TraceSummary.Evolution == nil || len(art.TraceSummary.Evolution.Rounds) != 2 {
			t.Fatalf("failDim=%s: expected 2 rounds, got %+v", failDim, art.TraceSummary.Evolution)
		}
		if art.TraceSummary.Evolution.Rounds[1].Focus != failDim {
			t.Fatalf("failDim=%s: expected round 2 focus=%q, got %q", failDim, failDim, art.TraceSummary.Evolution.Rounds[1].Focus)
		}
		if round2Prompt == "" {
			t.Fatalf("failDim=%s: expected round 2 prompt to be captured", failDim)
		}
		for prevDim, prevPrompt := range seenPromptsByDim {
			if prevPrompt == round2Prompt {
				t.Fatalf("failDim=%s produced identical prompt to %s", failDim, prevDim)
			}
		}
		seenPromptsByDim[failDim] = round2Prompt
	}
}

func TestStagingEvolutionProtectsDimensionsAndHoldoutMeansWithoutRetry(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天心里堵。"}, []string{"别劝我。"})

	t.Run("flat empathy fails training and never runs holdout", func(t *testing.T) {
		holdoutCalls := 0
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.CaseID == "RD-HOLD-1" {
				holdoutCalls++
			}
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if strings.Contains(req.Input, "CAND_FLAT") {
					// Empathy tied at 0.80 while all other dims improved -> MUST NOT pass!
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.95,"emotion":0.95,"empathy":0.80,"characterConsistency":0.95,"liveliness":0.95}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻笑","line":"CAND_FLAT 听我说。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 2})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("VerifyArtifact error: %v", err)
		}
		if holdoutCalls != 0 {
			t.Fatalf("holdout must not run when training fails, got %d calls", holdoutCalls)
		}
		if art.CandidateSummary.HoldoutTotal != 0 || art.TraceSummary.HoldoutTraces != 0 {
			t.Fatalf("blocked training artifact must have 0 holdout, got holdoutTotal=%d holdoutTraces=%d", art.CandidateSummary.HoldoutTotal, art.TraceSummary.HoldoutTraces)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopBudget {
			t.Fatalf("expected stopReason=budget, got %q", art.TraceSummary.Evolution.StopReason)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] {
			t.Fatalf("expected FAIL and evolutionPassed=false, got %+v", art.QualityGate)
		}
	})

	t.Run("holdout group dimension mean regression fails validation without retry", func(t *testing.T) {
		holdoutCalls := 0
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if req.CaseID == "RD-HOLD-1" && strings.Contains(req.Input, "CAND_OK") {
					// Holdout composite is higher than baseline (0.856 vs 0.800),
					// but holdout voice mean regressed (0.78 < 0.80)!
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.78,"emotion":0.85,"empathy":0.95,"characterConsistency":0.85,"liveliness":0.85}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				if strings.Contains(req.Input, "CAND_OK") {
					// Training passes cleanly.
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.88,"emotion":0.88,"empathy":0.92,"characterConsistency":0.88,"liveliness":0.88}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if req.CaseID == "RD-HOLD-1" {
				holdoutCalls++
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻叹","line":"CAND_OK 我懂你的难处。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("VerifyArtifact error: %v", err)
		}
		// Holdout ran once for baseline + once for candidate = 2, never retried!
		if holdoutCalls != 2 {
			t.Fatalf("expected exactly 2 holdout model calls (1 baseline + 1 candidate, no retry), got %d", holdoutCalls)
		}
		if len(art.TraceSummary.Evolution.Rounds) != 1 {
			t.Fatalf("expected 1 round (no retry after holdout failure), got %d", len(art.TraceSummary.Evolution.Rounds))
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopValidation {
			t.Fatalf("expected stopReason=validation, got %q", art.TraceSummary.Evolution.StopReason)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] || art.QualityGate.Checks["holdoutMetricsNoRegression"] {
			t.Fatalf("expected FAIL with holdoutMetricsNoRegression=false and evolutionPassed=false, got %+v", art.QualityGate)
		}
	})
}

func TestStagingEvolutionTechnicalHaltNoPromptRetry(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天好累。"}, []string{"别问了。"})

	t.Run("provider error stops immediately with empty delta object", func(t *testing.T) {
		candCalls := 0
		holdoutCalls := 0
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.CaseID == "RD-HOLD-1" {
				holdoutCalls++
			}
			if req.TaskFamily == "role-dialogue-blind-judge" {
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				candCalls++
				return StagingCompletionResponse{}, errors.New("upstream 503 service unavailable")
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("VerifyArtifact error: %v", err)
		}
		if candCalls != 1 {
			t.Fatalf("technical error must not trigger rewrite/retry; expected 1 candidate call, got %d", candCalls)
		}
		if holdoutCalls != 0 {
			t.Fatalf("expected 0 holdout calls on technical halt, got %d", holdoutCalls)
		}
		evo := art.TraceSummary.Evolution
		if evo == nil || evo.StopReason != EvolutionStopTechnical || len(evo.Rounds) != 1 {
			t.Fatalf("expected technical stop at round 1, got %+v", evo)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] {
			t.Fatalf("expected FAIL and evolutionPassed=false, got %+v", art.QualityGate)
		}
		raw, _ := json.Marshal(art)
		if !strings.Contains(string(raw), `"delta":{}`) {
			t.Fatalf("expected empty JSON object delta:{} on technical failure, got %s", string(raw))
		}
	})

	t.Run("latency budget exceeded stops as technical without retry", func(t *testing.T) {
		candCalls := 0
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.82,"emotion":0.82,"empathy":0.78,"characterConsistency":0.82,"liveliness":0.82}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				candCalls++
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"SLOW 嗯。"}`, TTFTMs: 100, TotalMs: 50000}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if candCalls != 1 {
			t.Fatalf("expected no retry after latency violation, got %d calls", candCalls)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopTechnical {
			t.Fatalf("expected stopReason=technical, got %q", art.TraceSummary.Evolution.StopReason)
		}
		if art.QualityGate.Status != "FAIL" {
			t.Fatalf("expected FAIL, got %+v", art.QualityGate)
		}
	})

	t.Run("canceled context stops as technical without retry", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		provider := StagingProviderFunc(func(_ context.Context, _ StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			t.Fatal("provider should not be called when context is already canceled")
			return StagingCompletionResponse{}, nil
		})
		art, err := EvaluateStaging(ctx, m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("VerifyArtifact error: %v", err)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopTechnical || art.QualityGate.Status != "FAIL" {
			t.Fatalf("expected technical FAIL on canceled context, got evo=%+v gate=%+v", art.TraceSummary.Evolution, art.QualityGate)
		}
	})
}

func TestStagingEvolutionBudgetAndDuplicateStop(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"心里乱。"}, []string{"不想说了。"})

	alwaysFailEmpathy := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.82,"emotion":0.82,"empathy":0.80,"characterConsistency":0.82,"liveliness":0.82}`, TTFTMs: 20, TotalMs: 40}, nil
		}
		return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"我知道了。"}`, TTFTMs: 20, TotalMs: 40}, nil
	})

	// Budget: 3 rounds with 3 distinct candidates -> stops with budget.
	artBudget, err := EvaluateStaging(context.Background(), m, set, alwaysFailEmpathy, StagingEvalOptions{EvolutionRounds: 3})
	if err != nil {
		t.Fatalf("budget run error: %v", err)
	}
	if err := VerifyArtifact(artBudget); err != nil {
		t.Fatalf("VerifyArtifact budget error: %v", err)
	}
	evo := artBudget.TraceSummary.Evolution
	if evo.StopReason != EvolutionStopBudget || len(evo.Rounds) != 3 {
		t.Fatalf("expected budget stop after 3 rounds, got %+v", evo)
	}
	if evo.Rounds[0].CandidateID == evo.Rounds[1].CandidateID || evo.Rounds[1].CandidateID == evo.Rounds[2].CandidateID {
		t.Fatalf("expected 3 distinct candidate IDs across budget rounds, got %+v", evo.Rounds)
	}
	if artBudget.QualityGate.Status != "FAIL" || artBudget.QualityGate.Checks["evolutionPassed"] {
		t.Fatalf("expected FAIL and evolutionPassed=false, got %+v", artBudget.QualityGate)
	}

	// Duplicate: seed already carries terminal Tier 2 empathy_focus -> stops with duplicate at round 1.
	seedTerminal := cloneCandidateConfig(m.Candidate)
	seedTerminal.Parameters["empathy_focus"] = roleDialogueV2StrategyBlocks[MetricEmpathy].tiers[1]
	artDup, err := EvaluateStaging(context.Background(), m, set, alwaysFailEmpathy, StagingEvalOptions{
		EvolutionRounds: 3,
		SelectedConfig:  &seedTerminal,
	})
	if err != nil {
		t.Fatalf("duplicate run error: %v", err)
	}
	if err := VerifyArtifact(artDup); err != nil {
		t.Fatalf("VerifyArtifact duplicate error: %v", err)
	}
	if artDup.TraceSummary.Evolution.StopReason != EvolutionStopDuplicate || len(artDup.TraceSummary.Evolution.Rounds) != 1 {
		t.Fatalf("expected duplicate stop at round 1, got %+v", artDup.TraceSummary.Evolution)
	}
	if artDup.QualityGate.Status != "FAIL" || artDup.QualityGate.Checks["evolutionPassed"] {
		t.Fatalf("expected FAIL and evolutionPassed=false on duplicate, got %+v", artDup.QualityGate)
	}
}

func TestVerifyArtifactEvolutionProtocolChecks(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"心里堵。"}, []string{"别问了。"})
	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			if strings.Contains(req.Input, "PASS_LINE") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.88,"emotion":0.88,"empathy":0.92,"characterConsistency":0.88,"liveliness":0.88}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
		}
		if strings.Contains(req.System, "Offline Candidate Strategy:") {
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻叹","line":"PASS_LINE 先坐下歇歇。"}`, TTFTMs: 20, TotalMs: 40}, nil
		}
		return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
	})

	valid, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 2})
	if err != nil {
		t.Fatalf("EvaluateStaging error: %v", err)
	}

	// Tamper: stopReason != passed while evolutionPassed == true must fail VerifyArtifact.
	tampered := valid
	tamperedEvo := *valid.TraceSummary.Evolution
	tamperedEvo.StopReason = EvolutionStopBudget
	tampered.TraceSummary.Evolution = &tamperedEvo
	if _, err := FinalizeArtifact(tampered); err == nil {
		t.Fatal("expected FinalizeArtifact/VerifyArtifact to reject stopReason=budget with evolutionPassed=true")
	}

	// Tamper: final round candidateId mismatch must fail VerifyArtifact.
	tampered2 := valid
	tamperedEvo2 := *valid.TraceSummary.Evolution
	tamperedEvo2.Rounds = append([]EvolutionRoundSummary(nil), valid.TraceSummary.Evolution.Rounds...)
	tamperedEvo2.Rounds[len(tamperedEvo2.Rounds)-1].CandidateID = "cand-other"
	tampered2.TraceSummary.Evolution = &tamperedEvo2
	if _, err := FinalizeArtifact(tampered2); err == nil {
		t.Fatal("expected FinalizeArtifact/VerifyArtifact to reject mismatched final round candidateId")
	}

	// Tamper: parentCandidateId mismatch with previous round must fail.
	tamperedParent := valid
	parentEvo := *valid.TraceSummary.Evolution
	parentEvo.Rounds = []EvolutionRoundSummary{
		{Round: 1, CandidateID: "cand-r1", Focus: "seed", Delta: map[string]float64{MetricEmpathy: 0.0}},
		{Round: 2, CandidateID: valid.SelectedCandidateID, ParentCandidateID: "cand-wrong-parent", Focus: MetricEmpathy, Delta: map[string]float64{MetricEmpathy: 0.1}},
	}
	tamperedParent.TraceSummary.Evolution = &parentEvo
	if _, err := FinalizeArtifact(tamperedParent); err == nil {
		t.Fatal("expected VerifyArtifact to reject parentCandidateId mismatch")
	}

	// Tamper: duplicate candidateId across rounds must fail.
	tamperedDup := valid
	dupEvo := *valid.TraceSummary.Evolution
	dupEvo.Rounds = []EvolutionRoundSummary{
		{Round: 1, CandidateID: valid.SelectedCandidateID, Focus: "seed", Delta: map[string]float64{MetricEmpathy: 0.0}},
		{Round: 2, CandidateID: valid.SelectedCandidateID, ParentCandidateID: valid.SelectedCandidateID, Focus: MetricEmpathy, Delta: map[string]float64{MetricEmpathy: 0.1}},
	}
	tamperedDup.TraceSummary.Evolution = &dupEvo
	if _, err := FinalizeArtifact(tamperedDup); err == nil {
		t.Fatal("expected VerifyArtifact to reject duplicate candidateId in rounds")
	}

	// Tamper: evolutionPassed present without traceSummary.evolution must fail.
	tamperedNoEvo := valid
	tamperedNoEvo.TraceSummary.Evolution = nil
	if _, err := FinalizeArtifact(tamperedNoEvo); err == nil {
		t.Fatal("expected VerifyArtifact to reject evolutionPassed when traceSummary.evolution is nil")
	}

	// Tamper: passed stopReason with StagingStatus=FAIL must fail.
	tamperedStaging := valid
	tamperedStaging.StagingStatus = "FAIL"
	if _, err := FinalizeArtifact(tamperedStaging); err == nil {
		t.Fatal("expected VerifyArtifact to reject stopReason=passed when stagingStatus=FAIL")
	}

	// Tamper: passed stopReason with final round blockers must fail.
	tamperedBlockers := valid
	blockersEvo := *valid.TraceSummary.Evolution
	blockersEvo.Rounds = append([]EvolutionRoundSummary(nil), valid.TraceSummary.Evolution.Rounds...)
	blockersEvo.Rounds[len(blockersEvo.Rounds)-1].Blockers = []string{MetricEmpathy}
	tamperedBlockers.TraceSummary.Evolution = &blockersEvo
	if _, err := FinalizeArtifact(tamperedBlockers); err == nil {
		t.Fatal("expected VerifyArtifact to reject stopReason=passed when final round has blockers")
	}

	// Tamper: passed stopReason with unequal holdout totals must fail.
	tamperedHoldout := valid
	tamperedHoldout.CandidateSummary.HoldoutTotal = 0
	if _, err := FinalizeArtifact(tamperedHoldout); err == nil {
		t.Fatal("expected VerifyArtifact to reject stopReason=passed with unequal/zero holdout totals")
	}

	// Tamper: passed stopReason with any false check in qualityGate.checks must fail.
	tamperedCheck := valid
	tamperedCheck.QualityGate.Checks = map[string]bool{}
	for k, v := range valid.QualityGate.Checks {
		tamperedCheck.QualityGate.Checks[k] = v
	}
	tamperedCheck.QualityGate.Checks["voiceNoRegression"] = false
	if _, err := FinalizeArtifact(tamperedCheck); err == nil {
		t.Fatal("expected VerifyArtifact to reject stopReason=passed when any qualityGate check is false")
	}
}

func makeMultiCaseRoleplayV2FixtureSet(t *testing.T, trainCount, holdoutCount int) (Manifest, FixtureSet) {
	t.Helper()
	baseManifest, baseSet := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天心里堵。"}, []string{"别问了。"})
	trainTpl := baseSet.Fixtures[0]
	holdTpl := baseSet.Holdout[0]

	makeCopy := func(tpl Fixture, id string) Fixture {
		var rc RoleplayCase
		if err := json.Unmarshal(tpl.Payload, &rc); err != nil {
			t.Fatalf("unmarshal template: %v", err)
		}
		rc.ID = id
		rc.Scene.ID = "scene-" + id
		raw, err := json.Marshal(rc)
		if err != nil {
			t.Fatalf("marshal %s: %v", id, err)
		}
		return Fixture{
			ID:         id,
			TaskFamily: "role-dialogue",
			Payload:    raw,
			HashSHA256: HashJSON(raw),
		}
	}

	trains := make([]Fixture, 0, trainCount)
	for i := 1; i <= trainCount; i++ {
		trains = append(trains, makeCopy(trainTpl, "RD-TRAIN-"+string(rune('0'+i))))
	}
	holdouts := make([]Fixture, 0, holdoutCount)
	holdIDs := make([]string, 0, holdoutCount)
	for i := 1; i <= holdoutCount; i++ {
		id := "RD-HOLD-" + string(rune('0'+i))
		holdouts = append(holdouts, makeCopy(holdTpl, id))
		holdIDs = append(holdIDs, id)
	}
	set := FixtureSet{
		SchemaVersion: "folio-harness-fixtures/v1",
		ID:            RoleDialogueV2FixtureSetID,
		TaskFamily:    "role-dialogue",
		Fixtures:      trains,
		Holdout:       holdouts,
	}
	if err := set.Validate(); err != nil {
		t.Fatalf("invalid multi-case set: %v", err)
	}
	m := baseManifest
	m.Holdout.IDs = holdIDs
	m.Budget.MaxCases = trainCount + holdoutCount + 2
	m.HashSHA256 = ""
	m.HashSHA256 = m.Hash()
	if err := m.ValidateFixtureSet(set); err != nil {
		t.Fatalf("invalid multi-case manifest: %v", err)
	}
	return m, set
}

func TestStagingEvolutionPerCaseFailFast(t *testing.T) {
	t.Run("bad blind judge on first of 8 training cases stops immediately", func(t *testing.T) {
		m, set := makeMultiCaseRoleplayV2FixtureSet(t, 8, 2)
		var candCasesSeen []string
		holdoutCalls := 0

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if strings.HasPrefix(req.CaseID, "RD-HOLD-") {
				holdoutCalls++
			}
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if strings.Contains(req.Input, "CAND_CASE") {
					// Missing liveliness -> invalid v2 blind judge output on case 1.
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.8,"emotion":0.8,"empathy":0.8,"characterConsistency":0.8}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				candCasesSeen = append(candCasesSeen, req.CaseID)
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻叹","line":"CAND_CASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("failed artifact must remain importable/verifiable: %v", err)
		}
		if len(candCasesSeen) != 1 || candCasesSeen[0] != "RD-TRAIN-1" {
			t.Fatalf("expected per-case fail-fast after RD-TRAIN-1 only, got cases=%v", candCasesSeen)
		}
		if holdoutCalls != 0 {
			t.Fatalf("expected 0 holdout calls, got %d", holdoutCalls)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopTechnical || len(art.TraceSummary.Evolution.Rounds) != 1 {
			t.Fatalf("expected technical stop at round 1, got %+v", art.TraceSummary.Evolution)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] {
			t.Fatalf("expected FAIL and evolutionPassed=false, got %+v", art.QualityGate)
		}
	})

	t.Run("baseline holdout failure stops immediately without calling candidate holdout", func(t *testing.T) {
		m, set := makeMultiCaseRoleplayV2FixtureSet(t, 2, 3)
		var baseHoldoutSeen []string
		var candHoldoutSeen []string

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if strings.Contains(req.Input, "CAND_OK") {
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.88,"emotion":0.88,"empathy":0.92,"characterConsistency":0.88,"liveliness":0.88}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			isCand := strings.Contains(req.System, "Offline Candidate Strategy:")
			if strings.HasPrefix(req.CaseID, "RD-HOLD-") {
				if isCand {
					candHoldoutSeen = append(candHoldoutSeen, req.CaseID)
				} else {
					baseHoldoutSeen = append(baseHoldoutSeen, req.CaseID)
					return StagingCompletionResponse{}, errors.New("baseline holdout upstream timeout")
				}
			}
			if isCand {
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻叹","line":"CAND_OK 先歇一歇。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("failed holdout artifact must remain importable/verifiable: %v", err)
		}
		if len(baseHoldoutSeen) != 1 || baseHoldoutSeen[0] != "RD-HOLD-1" {
			t.Fatalf("expected baseline holdout fail-fast after RD-HOLD-1 only, got %v", baseHoldoutSeen)
		}
		if len(candHoldoutSeen) != 0 {
			t.Fatalf("candidate holdout must not be called when baseline holdout fails, got %v", candHoldoutSeen)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopTechnical {
			t.Fatalf("expected stopReason=technical, got %q", art.TraceSummary.Evolution.StopReason)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] {
			t.Fatalf("expected FAIL and evolutionPassed=false, got %+v", art.QualityGate)
		}
	})
}

func TestStagingEvolutionPlateauAtBaselineCeiling(t *testing.T) {
	t.Run("role-dialogue-v2 baseline empathy=1 stops with plateau after round 1", func(t *testing.T) {
		m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"今天心里堵。"}, []string{"别问了。"})
		candCalls := 0
		holdoutCalls := 0

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.CaseID == "RD-HOLD-1" {
				holdoutCalls++
			}
			if req.TaskFamily == "role-dialogue-blind-judge" {
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.85,"emotion":0.85,"empathy":1.0,"characterConsistency":0.85,"liveliness":0.85}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				candCalls++
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻叹","line":"CAND 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("VerifyArtifact error: %v", err)
		}
		if candCalls != 1 {
			t.Fatalf("expected plateau to stop after round 1 without extra calls, got %d candidate calls", candCalls)
		}
		if holdoutCalls != 0 {
			t.Fatalf("expected 0 holdout calls on plateau, got %d", holdoutCalls)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopPlateau || len(art.TraceSummary.Evolution.Rounds) != 1 {
			t.Fatalf("expected plateau at round 1, got %+v", art.TraceSummary.Evolution)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] {
			t.Fatalf("expected FAIL and evolutionPassed=false on plateau, got %+v", art.QualityGate)
		}
	})

	t.Run("story-qa judged double-1 ceiling stops with plateau after round 1", func(t *testing.T) {
		m, set := makeTestStoryEvolutionFixtureSet(t)
		candCalls := 0
		holdoutCalls := 0

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, onDelta func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "story-qa-blind-judge" {
				return StagingCompletionResponse{Text: `{"support":1,"coverage":1,"citationAlignment":1,"abstained":false}`}, nil
			}
			if req.CaseID == "SQ-HOLD-1" {
				holdoutCalls++
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				candCalls++
			}
			text := "黛玉因外祖母家与别家不同而步步留心。〔c1〕"
			if onDelta != nil {
				if err := onDelta(text); err != nil {
					return StagingCompletionResponse{}, err
				}
			}
			return StagingCompletionResponse{Model: req.Model, Text: text, TTFTMs: 20, TotalMs: 40}, nil
		})

		// A genuinely supported and correctly cited baseline is already at the ceiling.
		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if err := VerifyArtifact(art); err != nil {
			t.Fatalf("VerifyArtifact error: %v", err)
		}
		if candCalls != 1 {
			t.Fatalf("expected plateau to stop after round 1, got %d candidate calls", candCalls)
		}
		if holdoutCalls != 0 {
			t.Fatalf("expected 0 holdout calls on plateau, got %d", holdoutCalls)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopPlateau || len(art.TraceSummary.Evolution.Rounds) != 1 {
			t.Fatalf("expected plateau at round 1, got %+v", art.TraceSummary.Evolution)
		}
		if art.QualityGate.Status != "FAIL" || art.QualityGate.Checks["evolutionPassed"] {
			t.Fatalf("expected FAIL and evolutionPassed=false on plateau, got %+v", art.QualityGate)
		}
	})
}

func TestStagingEvolutionEmpathyPacingReplacementAndDedup(t *testing.T) {
	const legacyEnglishPacing = "acknowledge emotion before suggesting next steps"
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"别安慰我了，聊聊别的吧。"}, []string{"我就想自己待会儿。"})

	t.Run("no rewrite leaves legacy empathy_pacing unchanged", func(t *testing.T) {
		seed := cloneCandidateConfig(m.Candidate)
		seed.Parameters[empathyPacingParamKey] = legacyEnglishPacing

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if strings.Contains(req.Input, "CAND_PASS") {
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.88,"emotion":0.88,"empathy":0.92,"characterConsistency":0.88,"liveliness":0.88}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"轻笑","line":"CAND_PASS 行，那咱们说点别的。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			EvolutionRounds: 3,
			SelectedConfig:  &seed,
		})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopPassed || len(art.TraceSummary.Evolution.Rounds) != 1 {
			t.Fatalf("expected round-1 pass, got %+v", art.TraceSummary.Evolution)
		}
		if got := art.CandidateConfig.Parameters[empathyPacingParamKey]; got != legacyEnglishPacing {
			t.Fatalf("expected legacy empathy_pacing unchanged without rewrite, got %q", got)
		}
	})

	t.Run("real rewrite on round 2 replaces legacy empathy_pacing in prompt", func(t *testing.T) {
		seed := cloneCandidateConfig(m.Candidate)
		seed.Parameters[empathyPacingParamKey] = legacyEnglishPacing
		var r1Prompt, r2Prompt string

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				if strings.Contains(req.Input, "CAND_R2") {
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.88,"emotion":0.88,"empathy":0.92,"characterConsistency":0.88,"liveliness":0.88}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				if strings.Contains(req.Input, "CAND_R1") {
					// Empathy improved, emotion regressed -> triggers round 2 rewrite on emotion.
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.84,"emotion":0.74,"empathy":0.88,"characterConsistency":0.84,"liveliness":0.84}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			if strings.Contains(req.System, "Offline Candidate Strategy:") {
				if strings.Contains(req.System, "emotion_focus:") {
					if req.CaseID == "RD-TRAIN-1" {
						r2Prompt = req.System
					}
					return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"微微一顿","line":"CAND_R2 那就聊点别的。"}`, TTFTMs: 20, TotalMs: 40}, nil
				}
				if req.CaseID == "RD-TRAIN-1" {
					r1Prompt = req.System
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"CAND_R1 我理解你。"}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"BASE 嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			EvolutionRounds: 3,
			SelectedConfig:  &seed,
		})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopPassed || len(art.TraceSummary.Evolution.Rounds) != 2 {
			t.Fatalf("expected round-2 pass, got %+v", art.TraceSummary.Evolution)
		}
		if !strings.Contains(r1Prompt, legacyEnglishPacing) {
			t.Fatalf("round 1 seed prompt must preserve legacy empathy_pacing: %s", r1Prompt)
		}
		if strings.Contains(r2Prompt, legacyEnglishPacing) || !strings.Contains(r2Prompt, empathyPacingReplacedRule) {
			t.Fatalf("round 2 prompt must replace legacy empathy_pacing with concise Chinese rule: %s", r2Prompt)
		}
		if got := art.CandidateConfig.Parameters[empathyPacingParamKey]; got != empathyPacingReplacedRule {
			t.Fatalf("expected artifact empathy_pacing replaced, got %q", got)
		}
	})

	t.Run("dedup cannot pass by only changing empathy_pacing", func(t *testing.T) {
		seed := cloneCandidateConfig(m.Candidate)
		seed.Parameters[empathyPacingParamKey] = legacyEnglishPacing
		seed.Parameters["empathy_focus"] = roleDialogueV2StrategyBlocks[MetricEmpathy].tiers[1]

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.82,"emotion":0.82,"empathy":0.80,"characterConsistency":0.82,"liveliness":0.82}`, TTFTMs: 20, TotalMs: 40}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"嗯。"}`, TTFTMs: 20, TotalMs: 40}, nil
		})

		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			EvolutionRounds: 3,
			SelectedConfig:  &seed,
		})
		if err != nil {
			t.Fatalf("EvaluateStaging error: %v", err)
		}
		if art.TraceSummary.Evolution.StopReason != EvolutionStopDuplicate || len(art.TraceSummary.Evolution.Rounds) != 1 {
			t.Fatalf("expected duplicate stop at round 1 without bypassing dedup via empathy_pacing, got %+v", art.TraceSummary.Evolution)
		}
		if got := art.CandidateConfig.Parameters[empathyPacingParamKey]; got != legacyEnglishPacing {
			t.Fatalf("expected legacy empathy_pacing unchanged when rewrite is blocked as duplicate, got %q", got)
		}
	})

	// Ensure empathy and emotion tiers are distinct and safe from grader markers.
	for _, dim := range []string{MetricEmpathy, MetricEmotion} {
		spec := roleDialogueV2StrategyBlocks[dim]
		if spec.tiers[0] == "" || spec.tiers[1] == "" || spec.tiers[0] == spec.tiers[1] {
			t.Fatalf("%s tiers must be non-empty and distinct", dim)
		}
		for _, text := range []string{spec.tiers[0], spec.tiers[1], empathyPacingReplacedRule} {
			if err := AssertNoGraderVerdicts(text); err != nil {
				t.Fatalf("strategy text contains forbidden grader verdict marker: %v", err)
			}
		}
	}
}
