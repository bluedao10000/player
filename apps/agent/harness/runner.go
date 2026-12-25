package harness

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// CandidateRunner is the only execution seam used by the offline A/B
// evaluator. Implementations can wrap RoleplayAdapter or StoryAdapter.
type CandidateRunner interface {
	Run(context.Context, CandidateConfig, Fixture) (Trace, error)
}

type CandidateRunnerFunc func(context.Context, CandidateConfig, Fixture) (Trace, error)

func (f CandidateRunnerFunc) Run(ctx context.Context, config CandidateConfig, fixture Fixture) (Trace, error) {
	return f(ctx, config, fixture)
}

type CaseResult struct {
	CandidateID string `json:"candidateId"`
	FixtureID   string `json:"fixtureId"`
	Holdout     bool   `json:"holdout"`
	Trace       Trace  `json:"trace"`
	Error       string `json:"error,omitempty"`
}

type EvaluationSummary struct {
	CandidateID   string `json:"candidateId"`
	Total         int    `json:"total"`
	Completed     int    `json:"completed"`
	Errors        int    `json:"errors"`
	HoldoutTotal  int    `json:"holdoutTotal"`
	HoldoutErrors int    `json:"holdoutErrors"`
}

type Evaluation struct {
	CandidateID string            `json:"candidateId"`
	Cases       []CaseResult      `json:"cases"`
	Summary     EvaluationSummary `json:"summary"`
}

// ABComparison intentionally compares execution outcomes only. Quality
// metrics remain hook-owned and are emitted in each trace when an evaluator
// supplies them, so this runner does not invent scores.
type ABComparison struct {
	BaselineCompleted  int `json:"baselineCompleted"`
	CandidateCompleted int `json:"candidateCompleted"`
	BaselineErrors     int `json:"baselineErrors"`
	CandidateErrors    int `json:"candidateErrors"`
}

type ABResult struct {
	ManifestID string       `json:"manifestId"`
	Baseline   Evaluation   `json:"baseline"`
	Candidate  Evaluation   `json:"candidate"`
	Comparison ABComparison `json:"comparison"`
}

// EvaluateAB executes both adapters over the training fixtures and held-out
// fixtures. Holdout values are copied before each call, and no proposer API is
// exposed, so candidate code cannot write back into the fixed set.
func EvaluateAB(ctx context.Context, manifest Manifest, set FixtureSet, baseline, candidate CandidateRunner) (ABResult, error) {
	if err := manifest.ValidateFixtureSet(set); err != nil {
		return ABResult{}, err
	}
	if manifest.Budget.MaxCases < len(set.Fixtures)+len(set.Holdout) {
		return ABResult{}, fmt.Errorf("runner: fixture count %d exceeds maxCases %d", len(set.Fixtures)+len(set.Holdout), manifest.Budget.MaxCases)
	}
	if baseline == nil || candidate == nil {
		return ABResult{}, errors.New("runner: baseline and candidate runners are required")
	}
	baselineConfig := CandidateConfig{PromptVersion: manifest.PromptBundle.ID, Strategy: "baseline"}
	candidateConfig := cloneCandidateConfig(manifest.Candidate)
	training := make([]Fixture, len(set.Fixtures))
	copy(training, set.Fixtures)
	holdout := selectHoldout(set, manifest.Holdout.IDs)
	base := runEvaluation(ctx, manifest.ID, "baseline", baseline, baselineConfig, training, holdout)
	cand := runEvaluation(ctx, manifest.ID, candidateConfig.Strategy, candidate, candidateConfig, training, holdout)
	return ABResult{
		ManifestID: manifest.ID,
		Baseline:   base,
		Candidate:  cand,
		Comparison: ABComparison{BaselineCompleted: base.Summary.Completed, CandidateCompleted: cand.Summary.Completed, BaselineErrors: base.Summary.Errors, CandidateErrors: cand.Summary.Errors},
	}, nil
}

func selectHoldout(set FixtureSet, ids []string) []Fixture {
	byID := make(map[string]Fixture, len(set.Holdout))
	for _, fixture := range set.Holdout {
		byID[fixture.ID] = fixture
	}
	out := make([]Fixture, 0, len(ids))
	for _, id := range ids {
		fixture := byID[id]
		fixture.Payload = append([]byte(nil), fixture.Payload...)
		out = append(out, fixture)
	}
	return out
}

func cloneCandidateConfig(config CandidateConfig) CandidateConfig {
	clone := config
	if config.Parameters != nil {
		clone.Parameters = make(map[string]string, len(config.Parameters))
		for key, value := range config.Parameters {
			clone.Parameters[key] = value
		}
	}
	return clone
}

func runEvaluation(ctx context.Context, manifestID, candidateID string, runner CandidateRunner, config CandidateConfig, training, holdout []Fixture) Evaluation {
	evaluation := Evaluation{CandidateID: candidateID, Cases: make([]CaseResult, 0, len(training)+len(holdout))}
	for _, group := range []struct {
		fixtures []Fixture
		heldOut  bool
	}{{training, false}, {holdout, true}} {
		for _, source := range group.fixtures {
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
			result := CaseResult{CandidateID: candidateID, FixtureID: fixture.ID, Holdout: group.heldOut, Trace: trace}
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
	return evaluation
}
