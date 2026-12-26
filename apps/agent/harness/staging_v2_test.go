package harness

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"folio.local/apps/agent/roleplay"
)

func makeTestRoleplayFixtureSet(t *testing.T, setID string, trainQuestions, holdoutQuestions []string) (Manifest, FixtureSet) {
	t.Helper()
	makeFixture := func(id string, questions []string) Fixture {
		rc := RoleplayCase{
			ID: id,
			Scene: roleplay.Scene{
				ID:            "scene-" + id,
				Character:     "lin_daiyu",
				CharacterName: "林黛玉",
				Label:         "潇湘馆夜谈",
				Prompt:        "保持原著时代语境与人物性格。",
				Opening:       "夜风微凉，你倒还肯来坐坐。",
				Disposition:   "敏锐、克制、重真情",
				Situation:     "秋夜窗前听雨",
				Goal:          "听对方把心里话说完",
				Hesitation:    "不轻信敷衍之词",
				Knowledge: []roleplay.Knowledge{
					{Kind: "fact", Text: "初进荣国府后的日常起居与诗社往来"},
				},
			},
			History: []roleplay.Exchange{
				{
					Input:  roleplay.Input{ID: "h1", Action: roleplay.Speak, Text: "今晚雨声不小。"},
					Mode:   roleplay.Acting,
					Answer: "可不是，打在竹叶上听着倒清净。",
					Mood:   roleplay.MoodCalm,
					Cue:    "拨了拨灯花",
				},
			},
			Questions: questions,
		}
		raw, err := json.Marshal(rc)
		if err != nil {
			t.Fatalf("marshal roleplay case %s: %v", id, err)
		}
		return Fixture{
			ID:         id,
			TaskFamily: "role-dialogue",
			Payload:    raw,
			HashSHA256: HashJSON(raw),
		}
	}

	train := makeFixture("RD-TRAIN-1", trainQuestions)
	holdout := makeFixture("RD-HOLD-1", holdoutQuestions)
	set := FixtureSet{
		SchemaVersion: "folio-harness-fixtures/v1",
		ID:            setID,
		TaskFamily:    "role-dialogue",
		Fixtures:      []Fixture{train},
		Holdout:       []Fixture{holdout},
	}
	if err := set.Validate(); err != nil {
		t.Fatalf("invalid test fixture set: %v", err)
	}

	bundleHash := strings.Repeat("a", 64)
	manifest := Manifest{
		SchemaVersion: "folio-harness/v1",
		ID:            "manifest-" + setID,
		Parent:        "root",
		TaskFamily:    "role-dialogue",
		PromptBundle:  BundleRef{ID: "roleplay-main", Version: "1.0.0", SHA256: bundleHash},
		PolicyBundle:  BundleRef{ID: "roleplay-policy", Version: "1.0.0", SHA256: bundleHash},
		Runtime:       RuntimeLock{Language: "go", Version: "1.25", Model: "staging/role-model", Offline: true},
		EvalSuite:     SuiteRef{ID: setID, Version: "1.0.0"},
		Seed:          42,
		Holdout:       HoldoutRef{FixtureSet: setID, IDs: []string{holdout.ID}},
		Budget:        Budget{MaxCases: 10, MaxTokens: 50000, TimeoutSeconds: 60},
		Candidate: CandidateConfig{
			PromptVersion: "roleplay-main",
			Strategy:      "candidate-v2",
			Model:         "staging/role-model",
			Parameters:    map[string]string{"voice_cadence": "specific_grounded"},
		},
	}
	manifest.HashSHA256 = manifest.Hash()
	if err := manifest.ValidateFixtureSet(set); err != nil {
		t.Fatalf("invalid test manifest: %v", err)
	}
	return manifest, set
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestRoleDialogueV1CompatibilityPreservesFourDimsAndV1Checks(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, "role-dialogue-v1-compat", []string{"今天心里有点堵。"}, []string{"我不想听大道理。"})
	var judgeSystems []string

	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			judgeSystems = append(judgeSystems, req.System)
			if strings.Contains(req.Input, "先坐下来缓口气") {
				return StagingCompletionResponse{
					Model:   req.Model,
					Text:    `{"voice":0.92,"emotion":0.90,"empathy":0.94,"characterConsistency":0.91}`,
					TTFTMs:  300,
					TotalMs: 600,
				}, nil
			}
			return StagingCompletionResponse{
				Model:   req.Model,
				Text:    `{"voice":0.76,"emotion":0.74,"empathy":0.75,"characterConsistency":0.77}`,
				TTFTMs:  300,
				TotalMs: 600,
			}, nil
		}
		if strings.Contains(req.System, "specific_grounded") {
			return StagingCompletionResponse{
				ReceiptID: "cand-1",
				Model:     req.Model,
				Text:      `{"mood":"warm","cue":"轻放茶盏","line":"先坐下来缓口气，不提那些大道理，我听你说。"}`,
				TTFTMs:    70,
				TotalMs:   190,
			}, nil
		}
		return StagingCompletionResponse{
			ReceiptID: "base-1",
			Model:     req.Model,
			Text:      `{"mood":"calm","cue":"","line":"我知道了。"}`,
			TTFTMs:    110,
			TotalMs:   260,
		}, nil
	})

	artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
		Model: "staging/role-model",
		Now:   func() time.Time { return time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyArtifact(artifact); err != nil {
		t.Fatalf("VerifyArtifact failed: %v", err)
	}
	if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
		t.Fatalf("expected v1 PASS/PASS, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
	}
	if _, ok := artifact.CandidateSummary.Metrics[MetricLiveliness]; ok {
		t.Fatalf("v1 artifact must not emit liveliness metric: %+v", artifact.CandidateSummary.Metrics)
	}
	if _, ok := artifact.Pairwise.MetricDelta[MetricLiveliness]; ok {
		t.Fatalf("v1 pairwise delta must not emit liveliness: %+v", artifact.Pairwise.MetricDelta)
	}
	for _, v2Check := range []string{"empathyNoRegression", "characterConsistencyNoRegression", "livelinessNoRegression"} {
		if _, exists := artifact.QualityGate.Checks[v2Check]; exists {
			t.Fatalf("v1 quality gate must not contain v2 check %q: %+v", v2Check, artifact.QualityGate.Checks)
		}
	}
	for _, sys := range judgeSystems {
		if strings.Contains(sys, `"liveliness":`) {
			t.Fatalf("v1 blind judge system prompt must not request liveliness JSON key: %s", sys)
		}
	}
	// TraceMetrics JSON must omit liveliness when unset (v1 compatibility).
	rawTM, err := json.Marshal(TraceMetrics{Voice: 0.9, Emotion: 0.85, Empathy: 0.9, CharacterConsistency: 0.88})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawTM), "liveliness") {
		t.Fatalf("v1 TraceMetrics JSON leaked zero liveliness field: %s", string(rawTM))
	}
}

func TestRoleDialogueV2BlindJudgeFiveDimsAggregateAndNoLeakage(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(
		t,
		RoleDialogueV2FixtureSetID,
		[]string{"今天被说了一顿，别给我讲道理。", "刚才那壶雨前茶凉了吧？", "行，那我就不硬撑了。"},
		[]string{"你觉得我该辞职吗？", "算了，我只是想找人听着。"},
	)
	// Even if manifest.ProposeCompose only lists the old 4 metrics, v2 must
	// still score liveliness in composite & pairwise deltas.
	m.ProposeCompose = &ProposeComposeSpec{
		Metrics: []string{MetricVoice, MetricEmotion, MetricEmpathy, MetricCharacterConsistency},
	}
	m.HashSHA256 = m.Hash()

	var judgeInputs []string
	var judgeSystems []string
	var judgeTurnCounts []int

	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			judgeSystems = append(judgeSystems, req.System)
			judgeInputs = append(judgeInputs, req.Input)
			if req.Stream {
				t.Errorf("blind judge must not stream")
			}
			if req.CandidateID != "" {
				t.Errorf("blind judge must not receive CandidateID, got %q", req.CandidateID)
			}
			for _, forbidden := range []string{"role-dialogue-v2", "v2", "v1", "candidate-v2", "specific_grounded", "voice_cadence", "baseline", "candidate", "roleplay-main"} {
				if strings.Contains(strings.ToLower(req.Input), strings.ToLower(forbidden)) {
					t.Errorf("blind judge input leaked %q: %s", forbidden, req.Input)
				}
				if strings.Contains(strings.ToLower(req.System), strings.ToLower(forbidden)) {
					t.Errorf("blind judge system leaked %q: %s", forbidden, req.System)
				}
			}
			var payload blindJudgePayload
			if err := json.Unmarshal([]byte(req.Input), &payload); err != nil {
				t.Errorf("invalid blind judge payload: %v", err)
			}
			if payload.Scene.CharacterName != "林黛玉" || len(payload.History) != 1 {
				t.Errorf("blind judge payload missing persona/history: %+v", payload)
			}
			judgeTurnCounts = append(judgeTurnCounts, len(payload.Turns))

			if strings.Contains(req.Input, "茶凉了我换一盏") {
				return StagingCompletionResponse{
					Model:   req.Model,
					Text:    `{"voice":0.90,"emotion":0.88,"empathy":0.94,"characterConsistency":0.92,"liveliness":0.96}`,
					TTFTMs:  9000,
					TotalMs: 18000,
				}, nil
			}
			return StagingCompletionResponse{
				Model:   req.Model,
				Text:    `{"voice":0.80,"emotion":0.78,"empathy":0.82,"characterConsistency":0.84,"liveliness":0.76}`,
				TTFTMs:  9000,
				TotalMs: 18000,
			}, nil
		}

		if strings.Contains(req.System, "specific_grounded") {
			return StagingCompletionResponse{
				ReceiptID: "cand-v2",
				Model:     req.Model,
				Text:      `{"mood":"warm","cue":"顺手添了些热水","line":"茶凉了我换一盏，不讲那些空道理，你坐着歇歇便是。"}`,
				TTFTMs:    80,
				TotalMs:   220,
			}, nil
		}
		return StagingCompletionResponse{
			ReceiptID: "base-v2",
			Model:     req.Model,
			Text:      `{"mood":"calm","cue":"微微点头","line":"嗯，你先别难过，要不要再多说一点？"}`,
			TTFTMs:    95,
			TotalMs:   250,
		}, nil
	})

	artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
		Model: "staging/role-model",
		Now:   func() time.Time { return time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyArtifact(artifact); err != nil {
		t.Fatalf("VerifyArtifact failed: %v", err)
	}
	if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
		t.Fatalf("expected v2 PASS/PASS, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
	}
	// Blind judge must receive full multi-turn dialogues (3 turns for train, 2 turns for holdout, x2 sides).
	slices.Sort(judgeTurnCounts)
	if !slices.Equal(judgeTurnCounts, []int{2, 2, 3, 3}) {
		t.Fatalf("expected full-round turn counts [2 2 3 3], got %v", judgeTurnCounts)
	}
	if len(judgeSystems) != 4 || !strings.Contains(judgeSystems[0], "liveliness") {
		t.Fatalf("expected v2 blind judge system prompt with liveliness, got count=%d", len(judgeSystems))
	}

	// Verify 5-dim metrics and exact 5-dim composite average:
	// candidate: (0.90 + 0.88 + 0.94 + 0.92 + 0.96) / 5 = 0.92
	// baseline:  (0.80 + 0.78 + 0.82 + 0.84 + 0.76) / 5 = 0.80
	if artifact.CandidateSummary.Metrics[MetricLiveliness] != 0.96 || artifact.BaselineSummary.Metrics[MetricLiveliness] != 0.76 {
		t.Fatalf("unexpected liveliness metrics: cand=%+v base=%+v", artifact.CandidateSummary.Metrics, artifact.BaselineSummary.Metrics)
	}
	if artifact.CandidateSummary.Composite != 0.92 || artifact.BaselineSummary.Composite != 0.80 {
		t.Fatalf("expected 5-dim composite 0.92 vs 0.80, got cand=%v base=%v", artifact.CandidateSummary.Composite, artifact.BaselineSummary.Composite)
	}
	if artifact.Metrics.Delta[MetricLiveliness] != 0.2 || artifact.Pairwise.MetricDelta[MetricLiveliness] != 0.2 {
		t.Fatalf("unexpected liveliness delta: artifact=%+v pairwise=%+v", artifact.Metrics.Delta, artifact.Pairwise.MetricDelta)
	}
	if len(artifact.Pairwise.Cases) != 2 {
		t.Fatalf("expected 2 per-case pairwise comparisons, got %d", len(artifact.Pairwise.Cases))
	}
	for _, pc := range artifact.Pairwise.Cases {
		if pc.MetricDelta[MetricLiveliness] != 0.2 {
			t.Fatalf("expected per-case liveliness delta 0.2, got %+v", pc)
		}
	}
	for _, check := range []string{"empathyNoRegression", "characterConsistencyNoRegression", "livelinessNoRegression"} {
		if !artifact.QualityGate.Checks[check] {
			t.Fatalf("expected v2 check %q true, got %+v", check, artifact.QualityGate.Checks)
		}
	}
}

func TestRoleDialogueV2MissingDimensionFailsClosed(t *testing.T) {
	t.Run("parseBlindRoleplayV2Scores strictly requires all 5 finite [0,1] metrics", func(t *testing.T) {
		badCases := []string{
			``,
			`not json`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.85,"characterConsistency":0.88}`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.85,"characterConsistency":0.88,"liveliness":null}`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.85,"characterConsistency":0.88,"liveliness":1.05}`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.85,"characterConsistency":0.88,"liveliness":-0.01}`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.85,"characterConsistency":0.88,"liveliness":0.8,"comment":"nice"}`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.85,"characterConsistency":0.88,"liveliness":0.8} {"extra":1}`,
		}
		for _, tc := range badCases {
			if _, err := parseBlindRoleplayV2Scores(tc); err == nil {
				t.Errorf("expected parseBlindRoleplayV2Scores(%q) to fail", tc)
			}
		}
		good, err := parseBlindRoleplayV2Scores("```json\n{\"voice\":0.9,\"emotion\":0.85,\"empathy\":0.92,\"characterConsistency\":0.88,\"liveliness\":0.91}\n```")
		if err != nil {
			t.Fatalf("expected valid v2 JSON to parse, got %v", err)
		}
		if good.Liveliness != 0.91 || good.Empathy != 0.92 {
			t.Fatalf("unexpected v2 scores: %+v", good)
		}
	})

	t.Run("v2 staging run fails both gates when blind judge omits liveliness", func(t *testing.T) {
		m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"第一句"}, []string{"第二句"})
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				return StagingCompletionResponse{
					Model: req.Model,
					Text:  `{"voice":0.9,"emotion":0.9,"empathy":0.9,"characterConsistency":0.9}`,
				}, nil
			}
			return StagingCompletionResponse{
				Model:   req.Model,
				Text:    `{"mood":"warm","cue":"","line":"我在听。"}`,
				TTFTMs:  50,
				TotalMs: 120,
			}, nil
		})
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{Model: "staging/role-model"})
		if err != nil {
			t.Fatal(err)
		}
		if artifact.QualityGate.Status != "FAIL" || artifact.StagingStatus != "FAIL" {
			t.Fatalf("expected missing liveliness to FAIL both gates, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
		if len(artifact.QualityGate.Reasons) == 0 || len(artifact.StagingReasons) == 0 {
			t.Fatalf("expected both gates to record reasons, got gate=%v staging=%v", artifact.QualityGate.Reasons, artifact.StagingReasons)
		}
	})

	t.Run("v2 staging run fails both gates when hook omits liveliness", func(t *testing.T) {
		m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"第一句"}, []string{"第二句"})
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			return StagingCompletionResponse{
				Model:   req.Model,
				Text:    `{"mood":"warm","cue":"","line":"我在听。"}`,
				TTFTMs:  50,
				TotalMs: 120,
			}, nil
		})
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			Model: "staging/role-model",
			RoleplayMetricsHook: func(RoleplayResult) QualityMetrics {
				return QualityMetrics{Voice: 0.9, Emotion: 0.9, Empathy: 0.9, CharacterConsistency: 0.9}
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if artifact.QualityGate.Status != "FAIL" || artifact.StagingStatus != "FAIL" {
			t.Fatalf("expected hook missing liveliness to FAIL both gates, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
		if artifact.QualityGate.Checks["requiredMetricsComplete"] {
			t.Fatalf("expected requiredMetricsComplete false, got %+v", artifact.QualityGate.Checks)
		}
	})
}

func TestRoleDialogueV2DimensionRegressionBlocksBothGatesWithReasons(t *testing.T) {
	cases := []struct {
		name      string
		dim       string
		checkName string
		candScore QualityMetrics
	}{
		{
			name:      "empathy below baseline fails both gates even with higher composite",
			dim:       MetricEmpathy,
			checkName: "empathyNoRegression",
			candScore: QualityMetrics{Voice: 0.96, Emotion: 0.95, Empathy: 0.79, CharacterConsistency: 0.92, Liveliness: 0.94},
		},
		{
			name:      "characterConsistency below baseline fails both gates even with higher composite",
			dim:       MetricCharacterConsistency,
			checkName: "characterConsistencyNoRegression",
			candScore: QualityMetrics{Voice: 0.96, Emotion: 0.95, Empathy: 0.92, CharacterConsistency: 0.78, Liveliness: 0.94},
		},
		{
			name:      "liveliness below baseline fails both gates even with higher composite",
			dim:       MetricLiveliness,
			checkName: "livelinessNoRegression",
			candScore: QualityMetrics{Voice: 0.96, Emotion: 0.95, Empathy: 0.92, CharacterConsistency: 0.92, Liveliness: 0.77},
		},
	}

	baseScore := QualityMetrics{Voice: 0.80, Emotion: 0.80, Empathy: 0.82, CharacterConsistency: 0.82, Liveliness: 0.82}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"第一轮", "第二轮"}, []string{"留出轮"})
			provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
				if req.TaskFamily == "role-dialogue-blind-judge" {
					scores := baseScore
					if strings.Contains(req.Input, "候选回复") {
						scores = tc.candScore
					}
					raw, _ := json.Marshal(scores)
					return StagingCompletionResponse{Model: req.Model, Text: string(raw)}, nil
				}
				if strings.Contains(req.System, "specific_grounded") {
					return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"","line":"候选回复"}`, TTFTMs: 60, TotalMs: 150}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"基线回复"}`, TTFTMs: 60, TotalMs: 150}, nil
			})

			artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{Model: "staging/role-model"})
			if err != nil {
				t.Fatal(err)
			}
			if artifact.Pairwise.CompositeDelta <= 0 {
				t.Fatalf("test setup expected positive composite delta, got %v", artifact.Pairwise.CompositeDelta)
			}
			if !artifact.QualityGate.Checks["holdoutNoRegression"] {
				t.Fatalf("test setup expected holdoutNoRegression=true, got %+v", artifact.QualityGate.Checks)
			}
			if artifact.QualityGate.Status != "FAIL" || artifact.StagingStatus != "FAIL" {
				t.Fatalf("expected %s regression to FAIL both gates, got gate=%+v staging=%s reasons=%v", tc.dim, artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
			}
			if artifact.QualityGate.Checks[tc.checkName] {
				t.Fatalf("expected %s check false, got %+v", tc.checkName, artifact.QualityGate.Checks)
			}
			hasDimReason := func(reasons []string) bool {
				for _, r := range reasons {
					if strings.Contains(r, tc.dim) {
						return true
					}
				}
				return false
			}
			if !hasDimReason(artifact.QualityGate.Reasons) {
				t.Fatalf("expected qualityGate.Reasons to record %s regression, got %v", tc.dim, artifact.QualityGate.Reasons)
			}
			if !hasDimReason(artifact.StagingReasons) {
				t.Fatalf("expected stagingReasons to record %s regression, got %v", tc.dim, artifact.StagingReasons)
			}
		})
	}

	t.Run("equal holdout empathy fails both gates despite higher composite", func(t *testing.T) {
		m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"第一轮", "第二轮"}, []string{"留出轮"})
		candEqual := QualityMetrics{Voice: 0.92, Emotion: 0.90, Empathy: 0.82, CharacterConsistency: 0.82, Liveliness: 0.82}
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				scores := baseScore
				if strings.Contains(req.Input, "候选回复") {
					scores = candEqual
				}
				raw, _ := json.Marshal(scores)
				return StagingCompletionResponse{Model: req.Model, Text: string(raw)}, nil
			}
			if strings.Contains(req.System, "specific_grounded") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"","line":"候选回复"}`, TTFTMs: 60, TotalMs: 150}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"基线回复"}`, TTFTMs: 60, TotalMs: 150}, nil
		})
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{Model: "staging/role-model"})
		if err != nil {
			t.Fatal(err)
		}
		if artifact.Pairwise.CompositeDelta <= 0 || artifact.QualityGate.Checks[roleHoldoutCheck] ||
			artifact.QualityGate.Status != "FAIL" || artifact.StagingStatus != "FAIL" {
			t.Fatalf("expected equal holdout empathy with higher composite to FAIL, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
	})
}

func TestStagingMultiTurnLatencyPerRequestP95ExcludesBlindJudgeAndKeepsPerCaseComparison(t *testing.T) {
	// 2 cases: train has 3 turns, holdout has 2 turns => 5 generation requests per side.
	m, set := makeTestRoleplayFixtureSet(
		t,
		RoleDialogueV2FixtureSetID,
		[]string{"一", "二", "三"},
		[]string{"四", "五"},
	)

	candLatencies := []struct {
		ttft  int64
		total int64
	}{
		{100, 400},  // train turn 1
		{200, 600},  // train turn 2
		{900, 1500}, // train turn 3
		{150, 500},  // holdout turn 1
		{300, 700},  // holdout turn 2
	}
	candIdx := 0

	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "role-dialogue-blind-judge" {
			// Huge blind judge latency must NEVER enter TTFT/Total latency stats.
			if strings.Contains(req.Input, "候选回答") {
				return StagingCompletionResponse{
					Model:   req.Model,
					Text:    `{"voice":0.92,"emotion":0.90,"empathy":0.93,"characterConsistency":0.91,"liveliness":0.94}`,
					TTFTMs:  99999,
					TotalMs: 99999,
				}, nil
			}
			return StagingCompletionResponse{
				Model:   req.Model,
				Text:    `{"voice":0.80,"emotion":0.80,"empathy":0.80,"characterConsistency":0.80,"liveliness":0.80}`,
				TTFTMs:  99999,
				TotalMs: 99999,
			}, nil
		}
		if strings.Contains(req.System, "specific_grounded") {
			lat := candLatencies[candIdx]
			candIdx++
			return StagingCompletionResponse{
				Model:   req.Model,
				Text:    `{"mood":"warm","cue":"","line":"候选回答"}`,
				TTFTMs:  lat.ttft,
				TotalMs: lat.total,
			}, nil
		}
		return StagingCompletionResponse{
			Model:   req.Model,
			Text:    `{"mood":"calm","cue":"","line":"基线回答"}`,
			TTFTMs:  120,
			TotalMs: 450,
		}, nil
	})

	// MaxP95LatencyMs=2000 must PASS because per-request P95 total is 1500 (whereas summed train total would be 2500).
	// MaxP95TTFTMs=1000 must PASS because per-request P95 TTFT is 900.
	policyPass := DefaultStagingPolicy()
	policyPass.MaxP95LatencyMs = 2000
	policyPass.MaxP95TTFTMs = 1000

	artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
		Model:         "staging/role-model",
		StagingPolicy: &policyPass,
	})
	if err != nil {
		t.Fatal(err)
	}
	if artifact.StagingStatus != "PASS" {
		t.Fatalf("expected PASS with per-request latency P95, got %s reasons=%v", artifact.StagingStatus, artifact.StagingReasons)
	}
	if artifact.Latency.Candidate.TTFT.Samples != 5 || artifact.Latency.Candidate.Total.Samples != 5 {
		t.Fatalf("expected 5 per-turn generation samples, got ttft=%+v total=%+v", artifact.Latency.Candidate.TTFT, artifact.Latency.Candidate.Total)
	}
	if artifact.Latency.Candidate.TTFT.P95Ms != 900 || artifact.Latency.Candidate.TTFT.MaxMs != 900 {
		t.Fatalf("expected per-turn TTFT P95/Max=900 (not min-per-case 150 or blind judge 99999), got %+v", artifact.Latency.Candidate.TTFT)
	}
	if artifact.Latency.Candidate.Total.P95Ms != 1500 || artifact.Latency.Candidate.Total.MaxMs != 1500 {
		t.Fatalf("expected per-turn Total P95/Max=1500 (not summed 2500 or blind judge 99999), got %+v", artifact.Latency.Candidate.Total)
	}
	// Per-case comparison is preserved, with per-turn averages rather than min(TTFT)/sum(Total).
	if len(artifact.Pairwise.Cases) != 2 {
		t.Fatalf("expected 2 per-case pairwise deltas, got %d", len(artifact.Pairwise.Cases))
	}
	trainCase := artifact.Pairwise.Cases[0]
	if trainCase.FixtureID != "RD-TRAIN-1" {
		t.Fatalf("unexpected first pairwise case: %+v", trainCase)
	}
	if trainCase.CandidateTTFTMs != 400 || trainCase.CandidateTotalMs != 833 {
		t.Fatalf("expected train case per-turn avg ttft=400 total=833, got ttft=%d total=%d", trainCase.CandidateTTFTMs, trainCase.CandidateTotalMs)
	}

	// Re-run with MaxP95TTFTMs=500: must FAIL because per-request P95 TTFT is 900 (min-per-case would have falsely passed).
	candIdx = 0
	policyTightTTFT := DefaultStagingPolicy()
	policyTightTTFT.MaxP95TTFTMs = 500
	artifactTight, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
		Model:         "staging/role-model",
		StagingPolicy: &policyTightTTFT,
	})
	if err != nil {
		t.Fatal(err)
	}
	if artifactTight.StagingStatus != "FAIL" {
		t.Fatalf("expected tight P95 TTFT gate (500ms vs 900ms) to FAIL, got PASS")
	}
}

func TestStagingEnableThinkingEnvAndProtocolIsolation(t *testing.T) {
	baseEnv := func(extra map[string]string) func(string) string {
		kv := map[string]string{
			"FOLIO_HARNESS_STAGING_BASE_URL": "https://gateway.example.test/v1",
			"FOLIO_HARNESS_STAGING_API_KEY":  "sk-staging-secret-123456",
			"FOLIO_HARNESS_STAGING_MODEL":    "staging/model-a",
		}
		for k, v := range extra {
			kv[k] = v
		}
		return func(k string) string { return kv[k] }
	}

	t.Run("env parsing supports omitted, auto, true, false, rejects invalid, keeps timeout", func(t *testing.T) {
		cfgDefault, err := LoadStagingGatewayConfigFromEnv(baseEnv(map[string]string{
			"FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS": "90",
		}))
		if err != nil {
			t.Fatal(err)
		}
		if cfgDefault.EnableThinking != nil || cfgDefault.Timeout != 90*time.Second {
			t.Fatalf("unexpected default config: %+v", cfgDefault)
		}
		rawDefault, _ := json.Marshal(cfgDefault)
		if strings.Contains(string(rawDefault), "enableThinking") {
			t.Fatalf("omitted EnableThinking should not appear in JSON: %s", string(rawDefault))
		}

		cfgAuto, err := LoadStagingGatewayConfigFromEnv(baseEnv(map[string]string{
			"FOLIO_HARNESS_STAGING_ENABLE_THINKING": "AUTO",
		}))
		if err != nil {
			t.Fatal(err)
		}
		if cfgAuto.EnableThinking != nil {
			t.Fatalf("expected auto to omit EnableThinking, got %v", *cfgAuto.EnableThinking)
		}

		cfgTrue, err := LoadStagingGatewayConfigFromEnv(baseEnv(map[string]string{
			"FOLIO_HARNESS_STAGING_ENABLE_THINKING": "true",
		}))
		if err != nil {
			t.Fatal(err)
		}
		if cfgTrue.EnableThinking == nil || !*cfgTrue.EnableThinking {
			t.Fatalf("expected EnableThinking=true, got %+v", cfgTrue.EnableThinking)
		}

		cfgFalse, err := LoadStagingGatewayConfigFromEnv(baseEnv(map[string]string{
			"FOLIO_HARNESS_STAGING_ENABLE_THINKING": "FALSE",
		}))
		if err != nil {
			t.Fatal(err)
		}
		if cfgFalse.EnableThinking == nil || *cfgFalse.EnableThinking {
			t.Fatalf("expected EnableThinking=false, got %+v", cfgFalse.EnableThinking)
		}

		for _, bad := range []string{"1", "0", "yes", "on", "invalid"} {
			if _, err := LoadStagingGatewayConfigFromEnv(baseEnv(map[string]string{
				"FOLIO_HARNESS_STAGING_ENABLE_THINKING": bad,
			})); err == nil {
				t.Errorf("expected invalid FOLIO_HARNESS_STAGING_ENABLE_THINKING=%q to fail closed", bad)
			}
		}
	})

	t.Run("chat_completions sends top-level enable_thinking bool only when set, responses never sends it", func(t *testing.T) {
		boolPtr := func(v bool) *bool { return &v }
		tests := []struct {
			name        string
			apiStyle    string
			thinking    *bool
			wantPath    string
			wantPresent bool
			wantVal     bool
		}{
			{
				name:        "chat_completions default omits enable_thinking",
				apiStyle:    "chat_completions",
				thinking:    nil,
				wantPath:    "/v1/chat/completions",
				wantPresent: false,
			},
			{
				name:        "chat_completions true sends enable_thinking=true",
				apiStyle:    "chat_completions",
				thinking:    boolPtr(true),
				wantPath:    "/v1/chat/completions",
				wantPresent: true,
				wantVal:     true,
			},
			{
				name:        "chat_completions false sends enable_thinking=false",
				apiStyle:    "chat_completions",
				thinking:    boolPtr(false),
				wantPath:    "/v1/chat/completions",
				wantPresent: true,
				wantVal:     false,
			},
			{
				name:        "responses with true must not send enable_thinking",
				apiStyle:    "responses",
				thinking:    boolPtr(true),
				wantPath:    "/v1/responses",
				wantPresent: false,
			},
			{
				name:        "responses with false must not send enable_thinking",
				apiStyle:    "responses",
				thinking:    boolPtr(false),
				wantPath:    "/v1/responses",
				wantPresent: false,
			},
		}

		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				var gotPath string
				var gotBody map[string]any
				client := &http.Client{
					Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
						gotPath = r.URL.Path
						raw, err := io.ReadAll(r.Body)
						if err != nil {
							return nil, err
						}
						if err := json.Unmarshal(raw, &gotBody); err != nil {
							return nil, err
						}
						var respJSON string
						if tc.apiStyle == "responses" {
							respJSON = `{"id":"resp-1","model":"staging/m1","output_text":"ok"}`
						} else {
							respJSON = `{"id":"chat-1","model":"staging/m1","choices":[{"message":{"content":"ok"}}]}`
						}
						return &http.Response{
							StatusCode: http.StatusOK,
							Header:     http.Header{"Content-Type": []string{"application/json"}},
							Body:       io.NopCloser(bytes.NewBufferString(respJSON)),
						}, nil
					}),
				}
				provider, err := NewHTTPStagingProvider(StagingGatewayConfig{
					BaseURL:        "https://gateway.example.test/v1",
					APIKey:         "sk-staging-secret-123456",
					Model:          "staging/m1",
					Timeout:        5 * time.Second,
					APIStyle:       tc.apiStyle,
					EnableThinking: tc.thinking,
					HTTPClient:     client,
				})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := provider.Complete(context.Background(), StagingCompletionRequest{
					Model:  "staging/m1",
					System: "sys",
					Input:  "hello",
					Stream: false,
				}, nil); err != nil {
					t.Fatal(err)
				}
				if gotPath != tc.wantPath {
					t.Fatalf("expected path %q, got %q", tc.wantPath, gotPath)
				}
				rawVal, present := gotBody["enable_thinking"]
				if present != tc.wantPresent {
					t.Fatalf("enable_thinking present=%t, want %t; body=%v", present, tc.wantPresent, gotBody)
				}
				if tc.wantPresent {
					bVal, ok := rawVal.(bool)
					if !ok || bVal != tc.wantVal {
						t.Fatalf("enable_thinking=%#v, want bool %t", rawVal, tc.wantVal)
					}
				}
			})
		}
	})
}

func TestRoleHoldoutIdenticalRepliesCannotWinFromJudgeNoise(t *testing.T) {
	m, set := makeTestRoleplayFixtureSet(t, RoleDialogueV2FixtureSetID, []string{"训练"}, []string{"留出"})
	for _, rounds := range []int{0, 3} {
		holdoutJudges, holdoutReplies := 0, 0
		provider := StagingProviderFunc(func(_ context.Context, r StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			isHoldout := r.CaseID == "RD-HOLD-1"
			resp := StagingCompletionResponse{Model: r.Model, TTFTMs: 5, TotalMs: 20}
			if r.TaskFamily == "role-dialogue-blind-judge" {
				if isHoldout {
					holdoutJudges++
				}
				resp.Text = `{"voice":0.8,"emotion":0.8,"empathy":0.8,"characterConsistency":0.8,"liveliness":0.8}`
				// A repeated evaluation of the identical holdout answer would
				// spuriously reward the candidate just for being second.
				if strings.Contains(r.Input, "训练候选") || holdoutJudges > 1 {
					resp.Text = `{"voice":0.8,"emotion":0.8,"empathy":0.9,"characterConsistency":0.8,"liveliness":0.8}`
				}
			} else {
				resp.Text = `{"mood":"calm","cue":"","line":"嗯，我在听。"}`
				if isHoldout {
					holdoutReplies++
				} else if strings.Contains(r.System, "Offline Candidate Strategy:") {
					resp.Text = `{"mood":"calm","cue":"","line":"训练候选，我懂你的难处。"}`
				}
			}
			return resp, nil
		})

		a, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: rounds})
		if err != nil {
			t.Fatal(err)
		}
		if holdoutJudges != 1 || holdoutReplies != 2 {
			t.Fatalf("rounds=%d want two fresh generations and one blind judgment, got %d and %d", rounds, holdoutReplies, holdoutJudges)
		}
		if a.Pairwise.MetricDelta[MetricEmpathy] <= 0 || !a.QualityGate.Checks["holdoutNoRegression"] ||
			a.QualityGate.Checks[roleHoldoutCheck] || a.StagingStatus != "FAIL" || a.QualityGate.Status != "FAIL" ||
			!strings.Contains(strings.Join(a.QualityGate.Reasons, " "), "holdout empathy must strictly improve") {
			t.Fatalf("rounds=%d training gain and holdout tie must fail: %+v, metrics=%+v", rounds, a.QualityGate, a.Pairwise.MetricDelta)
		}
		if rounds > 0 {
			evo := a.TraceSummary.Evolution
			if evo.StopReason != EvolutionStopValidation || len(evo.Rounds) != 1 || evo.Rounds[0].Delta[MetricEmpathy] <= 0 {
				t.Fatalf("failed holdout must not feed a retry: %+v", evo)
			}
		}
	}
}
