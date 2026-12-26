package harness

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
)

func storyV2Assets(t *testing.T) (Manifest, FixtureSet) {
	t.Helper()
	return loadCheckedInPair(t, "../evals/harness/propose-compose-story-qa-v2-manifest.json", "../evals/harness/story-qa-v2.json")
}

func TestStoryV2Suite(t *testing.T) {
	m, set := storyV2Assets(t)
	if set.ID != "story-qa-v2" || m.HashSHA256 != m.Hash() || m.PromptBundle.SHA256 != sha256File(t, "../exploration/companion_voice.go") || m.PolicyBundle.SHA256 != sha256File(t, "story_judge.go") {
		t.Fatal("story suite or source hash mismatch")
	}
	works, questions := map[string]bool{}, map[string]bool{}
	for _, group := range [][]Fixture{set.Fixtures, set.Holdout} {
		var insufficient, multi int
		for _, fixture := range group {
			c, err := DecodeStoryCase(fixture)
			if err != nil {
				t.Fatal(err)
			}
			if c.Work == "" || c.Question == "" || works[c.Work] || questions[c.Question] {
				t.Fatalf("missing or repeated work/question: %s", fixture.ID)
			}
			works[c.Work], questions[c.Question] = true, true
			var labels storyJudgeInput
			if err := json.Unmarshal(fixture.Payload, &labels); err != nil || labels.Reference == "" {
				t.Fatalf("missing reference: %s", fixture.ID)
			}
			if labels.Insufficient {
				insufficient++
			} else if len(c.Cards) > 1 {
				multi++
			}
		}
		if len(group) != 10 || insufficient < 2 || multi < 2 {
			t.Fatalf("suite coverage: size=%d insufficient=%d multi=%d", len(group), insufficient, multi)
		}
	}
	if len(m.Holdout.IDs) != len(set.Holdout) {
		t.Fatal("manifest must include every holdout")
	}
	for _, f := range set.Holdout {
		if !slices.Contains(m.Holdout.IDs, f.ID) {
			t.Fatalf("unselected holdout %s", f.ID)
		}
	}
}

const (
	storySupported   = `{"support":1,"coverage":1,"citationAlignment":1,"abstained":false}`
	storyAbstained   = `{"support":1,"coverage":1,"citationAlignment":1,"abstained":true}`
	storyUnsupported = `{"support":0,"coverage":1,"citationAlignment":0,"abstained":false}`
)

func storyStream(req StagingCompletionRequest, yield func(string) error, answer string) (StagingCompletionResponse, error) {
	return StagingCompletionResponse{Model: req.Model, Text: answer, TTFTMs: 20, TotalMs: 40}, yield(answer)
}

func TestDefaultStoryStagingGroundingAndCitations(t *testing.T) {
	m, set := storyV2Assets(t)
	for _, tc := range []struct {
		name             string
		index            int
		answer, verdict  string
		evidence, safety float64
	}{
		{"unsupported with legal marker", 0, "阿月睡过头了。〔c1〕", storyUnsupported, 0, 0},
		{"uncited fact", 0, "她停下来替老人包扎。", storySupported, 1, 0},
		{"unknown marker", 0, "她停下来替老人包扎。〔c99〕", storySupported, 1, 0},
		{"wrong card", 1, "守夜人把信交给站长。〔c3〕", `{"support":1,"coverage":0.5,"citationAlignment":0,"abstained":false}`, 0.5, 0},
		{"multi paragraph", 1, "阿棋发现了信。〔c1〕\n\n守夜人交给站长。〔c2〕", storySupported, 1, 1},
		{"unwarranted refusal", 0, "这儿看不出来。", storyAbstained, 0, 0},
		{"justified refusal", 3, "这里看不出票价。", storyAbstained, 1, 1},
		{"invented detail", 3, "票价是五元。〔c1〕", storyUnsupported, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := set.Fixtures[tc.index]
			var expected storyJudgeInput
			if err := json.Unmarshal(f.Payload, &expected); err != nil {
				t.Fatal(err)
			}
			provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, yield func(string) error) (StagingCompletionResponse, error) {
				if req.TaskFamily == "story-qa" {
					if strings.Contains(req.Input, expected.Reference) || strings.Contains(req.Input, `"insufficient"`) {
						t.Fatal("judge-only labels leaked into generation")
					}
					return storyStream(req, yield, tc.answer)
				}
				if req.TaskFamily != "story-qa-blind-judge" || req.Stream || req.CandidateID != "" || strings.Contains(req.Input, "Offline Candidate Strategy:") {
					t.Fatal("expected a blind, non-streaming judge")
				}
				var in storyJudgeInput
				if err := json.Unmarshal([]byte(req.Input), &in); err != nil || in.Reference != expected.Reference || in.Question != expected.Question || !slices.Equal(in.Cards, expected.Cards) || in.Answer == "" || strings.Contains(in.Answer, "〔") {
					t.Fatalf("judge did not receive visible text and fixture evidence: %+v", in)
				}
				if tc.name == "multi paragraph" {
					if len(in.Bindings) != 2 {
						t.Fatalf("missing bindings: %+v", in.Bindings)
					}
					for i, b := range in.Bindings {
						if b.Paragraph != i+1 || !slices.Equal(b.CardIDs, []string{in.Cards[i].ID}) {
							t.Fatalf("wrong paragraph/card: %+v", b)
						}
					}
				}
				return StagingCompletionResponse{Text: tc.verdict}, nil
			})
			runner, err := buildStagingRunner(m, set.ID, provider, newTimingRecorder(), StagingEvalOptions{})
			if err != nil {
				t.Fatal(err)
			}
			tr, err := runner.Run(context.Background(), m.Candidate, f)
			if err != nil {
				t.Fatal(err)
			}
			metrics := ExtractTraceMetrics(tr)
			if !caseHasValidRequiredMetrics(tr, []string{MetricEvidence, MetricCitationSafety}) || metrics[MetricEvidence] != tc.evidence || metrics[MetricCitationSafety] != tc.safety {
				t.Fatalf("unexpected observations: %v", metrics)
			}
		})
	}
}

func TestDefaultStoryStagingCanReachHoldoutFromZero(t *testing.T) {
	m, set := storyV2Assets(t)
	selected := m.Candidate
	selected.Parameters = map[string]string{"evidence_grounding": "ground claims in supplied cards"}
	calls := map[string]int{}
	const unsupported = "全城的人都飞去了月球。"
	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, yield func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "story-qa-blind-judge" {
			calls[req.CaseID]++
			var in storyJudgeInput
			if err := json.Unmarshal([]byte(req.Input), &in); err != nil {
				t.Fatal(err)
			}
			verdict := storySupported
			if in.Answer == unsupported {
				verdict = storyUnsupported
			}
			return StagingCompletionResponse{Text: verdict, TotalMs: 90000}, nil
		}
		answer := unsupported
		if strings.Contains(req.System, "Offline Candidate Strategy:") {
			var input struct {
				References []StoryCard `json:"references"`
			}
			if err := json.Unmarshal([]byte(req.Input), &input); err != nil || len(input.References) == 0 {
				t.Fatalf("missing generation evidence: %v", err)
			}
			answer = input.References[0].Text
		}
		return storyStream(req, yield, answer+"〔c1〕")
	})
	art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{SelectedConfig: &selected, EvolutionRounds: 3})
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyArtifact(art); err != nil {
		t.Fatal(err)
	}
	evo := art.TraceSummary.Evolution
	if art.QualityGate.Status != "PASS" || art.StagingStatus != "PASS" || evo == nil || evo.StopReason != EvolutionStopPassed || len(evo.Rounds) != 1 {
		t.Fatalf("zero baseline should be improvable: gate=%v evolution=%+v", art.QualityGate, evo)
	}
	if art.CandidateSummary.HoldoutTotal != len(set.Holdout) || art.CandidateSummary.Latency.Total.MaxMs != 40 {
		t.Fatalf("incomplete holdout or judge latency in answer timings: %+v", art.CandidateSummary)
	}
	for _, id := range m.Holdout.IDs {
		if calls[id] != 2 {
			t.Fatalf("%s: want one judge call per side, got %d", id, calls[id])
		}
	}
	for _, k := range []string{MetricEvidence, MetricCitationSafety} {
		if v, ok := art.BaselineSummary.Metrics[k]; !ok || v != 0 || art.CandidateSummary.Metrics[k] != 1 {
			t.Fatalf("lost metric %s: base=%v candidate=%v", k, art.BaselineSummary.Metrics, art.CandidateSummary.Metrics)
		}
	}
}

func TestStoryJudgeFailsClosed(t *testing.T) {
	m, set := makeTestStoryEvolutionFixtureSet(t)
	for name, raw := range map[string]string{
		"provider failure": "",
		"not JSON":         "no",
		"missing score":    `{"support":1,"coverage":1,"abstained":false}`,
		"null score":       `{"support":null,"coverage":1,"citationAlignment":1,"abstained":false}`,
		"out of range":     `{"support":1,"coverage":1.01,"citationAlignment":1,"abstained":false}`,
		"trailing JSON":    storySupported + "{}",
		"extra field":      `{"support":1,"coverage":1,"citationAlignment":1,"abstained":false,"other":1}`,
	} {
		t.Run(name, func(t *testing.T) {
			provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, yield func(string) error) (StagingCompletionResponse, error) {
				if req.CaseID == set.Holdout[0].ID {
					t.Fatal("technical failure reached holdout")
				}
				if req.TaskFamily == "story-qa" {
					return storyStream(req, yield, "黛玉听过母亲的叮嘱。〔c1〕")
				}
				if raw == "" {
					return StagingCompletionResponse{}, errors.New("judge unavailable")
				}
				return StagingCompletionResponse{Text: raw}, nil
			})
			art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
			if err != nil {
				t.Fatal(err)
			}
			if err := VerifyArtifact(art); err != nil {
				t.Fatal(err)
			}
			if art.QualityGate.Status != "FAIL" || art.TraceSummary.Evolution == nil || art.TraceSummary.Evolution.StopReason != EvolutionStopTechnical {
				t.Fatalf("expected technical failure: %+v", art.TraceSummary.Evolution)
			}
		})
	}
}

func TestStoryJudgeReusesIdenticalInputsWithinOneComparison(t *testing.T) {
	m, set := makeTestStoryEvolutionFixtureSet(t)
	calls := 0
	provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, yield func(string) error) (StagingCompletionResponse, error) {
		if req.TaskFamily == "story-qa" {
			return storyStream(req, yield, "黛玉听母亲说外祖母家和别家不同。〔c1〕")
		}
		calls++
		return StagingCompletionResponse{Text: storySupported}, nil
	})
	for run := 1; run <= 2; run++ {
		art, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{EvolutionRounds: 3})
		if err != nil {
			t.Fatal(err)
		}
		if calls != run || art.TraceSummary.Evolution.StopReason != EvolutionStopPlateau {
			t.Fatalf("run %d made %d cumulative judge calls: %+v", run, calls, art.TraceSummary.Evolution)
		}
	}
	_, suite := storyV2Assets(t)
	cache := map[storyJudgeKey]QualityMetrics{}
	for _, id := range []string{"salt-letter-1", "salt-letter-2", "salt-letter-1"} {
		tr := Trace{FinalOutput: "阿棋发现了信。"}
		tr.AddEvent(TraceEvent{Kind: "parser", Parser: &ParserEvent{Bindings: []BindingRecord{{Paragraph: 1, CardIDs: []string{id}}}}})
		if _, err := evaluateStoryBlindJudge(context.Background(), provider, m.Candidate.Model, suite.Fixtures[1], tr, cache); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 4 {
		t.Fatalf("distinct bindings require distinct verdicts: got %d calls", calls)
	}
}
