package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"folio.local/apps/agent/harness"
)

func makeValidArtifact(t *testing.T, withEvolution bool, mutate func(*harness.EvalArtifact)) []byte {
	t.Helper()
	seedCfg := harness.CandidateConfig{
		PromptVersion: "v2",
		Strategy:      "seed-strategy",
		Model:         "qwen3.8-flash",
		Parameters:    map[string]string{"tone": "seed-tone"},
	}
	finalCfg := harness.CandidateConfig{
		PromptVersion: "v2",
		Strategy:      "evolved-empathy",
		Model:         "qwen3.8-flash",
		Parameters:    map[string]string{"empathy_focus": "validate-emotion-first"},
	}
	manifestID := "role-dialogue-propose-compose-v2-003"
	seedID := harness.StableCandidateID(manifestID, seedCfg)
	finalID := harness.StableCandidateID(manifestID, finalCfg)
	baseID := harness.StableCandidateID(manifestID, harness.CandidateConfig{PromptVersion: "baseline"})

	checks := map[string]bool{
		"selected":               true,
		"independentRoleHoldout": true,
		"candidateEvaluated":     true,
		"holdoutEvaluated":       true,
		"candidateErrors":        true,
		"holdoutErrors":          true,
		"compositeScore":         true,
		"metricScore":            true,
		"candidateWins":          true,
	}
	var evo *harness.EvolutionSummary
	if withEvolution {
		checks["evolutionPassed"] = true
		evo = &harness.EvolutionSummary{
			MaxRounds:  3,
			StopReason: harness.EvolutionStopPassed,
			Rounds: []harness.EvolutionRoundSummary{
				{
					Round:       1,
					CandidateID: seedID,
					Focus:       "seed",
					Delta:       map[string]float64{"empathy": 0.0, "liveliness": 0.02},
					Blockers:    []string{"empathy"},
				},
				{
					Round:             2,
					CandidateID:       finalID,
					ParentCandidateID: seedID,
					Focus:             "empathy",
					Delta:             map[string]float64{"empathy": 0.08, "liveliness": 0.03},
				},
			},
		}
	}

	a := harness.EvalArtifact{
		SchemaVersion:       harness.ArtifactSchemaVersion,
		RunID:               "srun-role-dialogue-20261221164000-deadbeef",
		CreatedAt:           "2026-12-21T08:40:00Z",
		TaskFamily:          "role-dialogue",
		Source:              "staging",
		ManifestID:          manifestID,
		ManifestHash:        strings.Repeat("a", 64),
		FixtureSetID:        "role-dialogue-v2",
		TrainingHash:        strings.Repeat("b", 64),
		SelectedCandidateID: finalID,
		BaselineCandidateID: baseID,
		CandidateConfig:     finalCfg,
		QualityGate: harness.QualityGateResult{
			Status: "PASS",
			Checks: checks,
		},
		StagingStatus: "PASS",
		BaselineSummary: harness.StagingSideSummary{
			CandidateID:  baseID,
			Total:        12,
			Completed:    12,
			HoldoutTotal: 4,
			Composite:    0.78,
		},
		CandidateSummary: harness.StagingSideSummary{
			CandidateID:   finalID,
			Total:         12,
			Completed:     12,
			HoldoutTotal:  4,
			HoldoutErrors: 0,
			Composite:     0.86,
		},
		Pairwise: harness.PairwiseSummary{
			Winner:         "candidate",
			CompositeDelta: 0.08,
		},
		Metrics: harness.ArtifactMetricsSummary{
			BaselineScore:  0.78,
			CandidateScore: 0.86,
			CompositeDelta: 0.08,
		},
		TraceSummary: harness.ArtifactTraceSummary{
			TraceSchemaVersion: "folio-trace/v1",
			TotalTraces:        24,
			HoldoutTraces:      8,
			Evolution:          evo,
		},
	}
	for i := 0; i < 12; i++ {
		a.Pairwise.Cases = append(a.Pairwise.Cases, harness.PairwiseCaseDelta{
			FixtureID: fmt.Sprintf("fixture-%d", i), Holdout: i >= 8, Winner: "candidate",
			BaselineComposite: .78, CandidateComposite: .86, CompositeDelta: .08,
			MetricDelta: map[string]float64{"empathy": .08, "liveliness": .08, "voice": .08, "emotion": .08, "characterConsistency": .08},
		})
	}
	if mutate != nil {
		mutate(&a)
	}
	// Compute hash directly so tests can also construct invalid/FAIL artifacts
	// that FinalizeArtifact would reject.
	a.ArtifactSHA256 = ""
	hash, err := a.ComputeSHA256()
	if err != nil {
		t.Fatalf("ComputeSHA256: %v", err)
	}
	a.ArtifactSHA256 = hash
	raw, err := json.Marshal(a)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	return raw
}

func TestRenderArtifact_EvolutionPass(t *testing.T) {
	raw := makeValidArtifact(t, true, nil)
	out, err := renderArtifact(raw)
	if err != nil {
		t.Fatalf("expected passing evolution artifact to render, got err: %v", err)
	}
	if !strings.Contains(out, "validate-emotion-first") {
		t.Fatalf("expected rendered suffix to contain final evolved parameter, got %q", out)
	}
	if strings.Contains(out, "seed-tone") {
		t.Fatalf("rendered suffix must not contain seed parameter, got %q", out)
	}
}

func TestRenderArtifact_LegacyPassCompatible(t *testing.T) {
	raw := makeValidArtifact(t, false, nil)
	out, err := renderArtifact(raw)
	if err != nil {
		t.Fatalf("expected legacy non-evolution artifact to render, got err: %v", err)
	}
	if !strings.Contains(out, "validate-emotion-first") {
		t.Fatalf("unexpected rendered suffix: %q", out)
	}
}

func TestRenderArtifact_RejectsLegacyWithStrayEvolutionPassed(t *testing.T) {
	for _, val := range []bool{false, true} {
		raw := makeValidArtifact(t, false, func(a *harness.EvalArtifact) {
			a.QualityGate.Checks["evolutionPassed"] = val
		})
		if _, err := renderArtifact(raw); err == nil {
			t.Fatalf("expected legacy artifact with evolutionPassed=%v to be rejected", val)
		}
	}
}

func TestRenderArtifact_RejectsNonPassedStopReasons(t *testing.T) {
	stopReasons := []string{
		harness.EvolutionStopBudget,
		harness.EvolutionStopDuplicate,
		harness.EvolutionStopTechnical,
		harness.EvolutionStopValidation,
		harness.EvolutionStopPlateau,
	}
	for _, reason := range stopReasons {
		raw := makeValidArtifact(t, true, func(a *harness.EvalArtifact) {
			a.TraceSummary.Evolution.StopReason = reason
			a.QualityGate.Checks["evolutionPassed"] = false
			a.QualityGate.Status = "FAIL"
		})
		if _, err := renderArtifact(raw); err == nil {
			t.Fatalf("expected stopReason=%q artifact to be rejected", reason)
		}
		// Even if someone forged PASS statuses with a non-passed stopReason.
		forged := makeValidArtifact(t, true, func(a *harness.EvalArtifact) {
			a.TraceSummary.Evolution.StopReason = reason
			a.QualityGate.Checks["evolutionPassed"] = true
			a.QualityGate.Status = "PASS"
		})
		if _, err := renderArtifact(forged); err == nil {
			t.Fatalf("expected forged PASS artifact with stopReason=%q to be rejected", reason)
		}
	}
}

func TestRenderArtifact_RejectsMissingOrFalseEvolutionPassed(t *testing.T) {
	rawFalse := makeValidArtifact(t, true, func(a *harness.EvalArtifact) {
		a.QualityGate.Checks["evolutionPassed"] = false
	})
	if _, err := renderArtifact(rawFalse); err == nil {
		t.Fatal("expected evolutionPassed=false to be rejected")
	}

	rawMissing := makeValidArtifact(t, true, func(a *harness.EvalArtifact) {
		delete(a.QualityGate.Checks, "evolutionPassed")
	})
	if _, err := renderArtifact(rawMissing); err == nil {
		t.Fatal("expected missing evolutionPassed to be rejected")
	}
}

func TestRenderArtifact_RejectsMismatchedFinalCandidateID(t *testing.T) {
	raw := makeValidArtifact(t, true, func(a *harness.EvalArtifact) {
		a.TraceSummary.Evolution.Rounds[1].CandidateID = "cand-other"
	})
	if _, err := renderArtifact(raw); err == nil {
		t.Fatal("expected mismatched final round candidateId to be rejected")
	}
}

func TestRenderArtifact_RejectsMissingRealHoldout(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*harness.EvalArtifact)
	}{
		{"zero_baseline_holdout", func(a *harness.EvalArtifact) { a.BaselineSummary.HoldoutTotal = 0 }},
		{"zero_candidate_holdout", func(a *harness.EvalArtifact) { a.CandidateSummary.HoldoutTotal = 0 }},
		{"holdout_errors", func(a *harness.EvalArtifact) { a.CandidateSummary.HoldoutErrors = 1 }},
		{"zero_holdout_traces", func(a *harness.EvalArtifact) { a.TraceSummary.HoldoutTraces = 0 }},
		{"holdout_check_false", func(a *harness.EvalArtifact) { a.QualityGate.Checks["holdoutEvaluated"] = false }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := makeValidArtifact(t, true, tc.mutate)
			if _, err := renderArtifact(raw); err == nil {
				t.Fatalf("expected %s to be rejected", tc.name)
			}
		})
	}
}

func TestRenderArtifactRechecksIndependentRoleHoldout(t *testing.T) {
	for name, mutate := range map[string]func(*harness.EvalArtifact){
		"old verdict":         func(a *harness.EvalArtifact) { delete(a.QualityGate.Checks, "independentRoleHoldout") },
		"missing pairs":       func(a *harness.EvalArtifact) { a.Pairwise.Cases = nil },
		"overlap":             func(a *harness.EvalArtifact) { a.Pairwise.Cases[8].FixtureID = a.Pairwise.Cases[0].FixtureID },
		"missing dimension":   func(a *harness.EvalArtifact) { delete(a.Pairwise.Cases[8].MetricDelta, "voice") },
		"regressed dimension": func(a *harness.EvalArtifact) { a.Pairwise.Cases[8].MetricDelta["voice"] = -.3 },
		"empathy tie": func(a *harness.EvalArtifact) {
			for i, d := range []float64{.1, .2, -.3, 0} {
				a.Pairwise.Cases[8+i].MetricDelta["empathy"] = d
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			for _, evo := range []bool{false, true} {
				raw := makeValidArtifact(t, evo, mutate)
				if _, err := renderArtifact(raw); err == nil {
					t.Fatalf("render accepted insufficient evidence (evolution=%t)", evo)
				}
			}
		})
	}
}
