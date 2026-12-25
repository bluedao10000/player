package harness

import (
	"fmt"
	"slices"
)

// QualityGatePolicy contains release thresholds for an automated Harness run.
// It is deliberately independent from any human approval workflow.
type QualityGatePolicy struct {
	MinCompositeScore    float64 `json:"minCompositeScore"`
	MinMetricScore       float64 `json:"minMetricScore"`
	MaxCandidateErrors   int     `json:"maxCandidateErrors"`
	MaxHoldoutErrors     int     `json:"maxHoldoutErrors"`
	RequireCandidateWins bool    `json:"requireCandidateWins"`
}

type QualityGateResult struct {
	Status  string          `json:"status"`
	Reasons []string        `json:"reasons,omitempty"`
	Checks  map[string]bool `json:"checks"`
}

// DefaultQualityGatePolicy returns conservative release defaults that require
// zero holdout errors and non-empty quality signals.
func DefaultQualityGatePolicy() QualityGatePolicy {
	return QualityGatePolicy{
		MinCompositeScore:    0.75,
		MinMetricScore:       0.65,
		MaxCandidateErrors:   0,
		MaxHoldoutErrors:     0,
		RequireCandidateWins: true,
	}
}

// EvaluateQualityGate makes a deterministic release decision from generated
// results and the post-selection A/B evaluation. It never consults a human
// approval state and fails closed when evidence is incomplete.
func EvaluateQualityGate(result GenerateResult, ab ABResult, policy QualityGatePolicy) QualityGateResult {
	checks := map[string]bool{}
	checks["selected"] = result.Selected.CandidateID != "" && result.Selected.CandidateID != result.Baseline.CandidateID
	checks["candidateEvaluated"] = ab.Candidate.Summary.Total > 0
	checks["holdoutEvaluated"] = ab.Candidate.Summary.HoldoutTotal > 0
	checks["candidateErrors"] = ab.Candidate.Summary.Total > 0 && ab.Candidate.Summary.Errors <= policy.MaxCandidateErrors
	checks["holdoutErrors"] = ab.Candidate.Summary.HoldoutTotal > 0 && ab.Candidate.Summary.HoldoutErrors <= policy.MaxHoldoutErrors
	checks["compositeScore"] = len(result.Selected.Metrics.Values) > 0 && result.Selected.Metrics.CompositeScore >= policy.MinCompositeScore
	checks["metricScore"] = len(result.Selected.Metrics.Values) > 0
	for _, value := range result.Selected.Metrics.Values {
		if value < policy.MinMetricScore {
			checks["metricScore"] = false
			break
		}
	}
	checks["candidateWins"] = !policy.RequireCandidateWins || result.Selected.Metrics.CompositeScore > result.Baseline.Metrics.CompositeScore

	names := make([]string, 0, len(checks))
	for name := range checks {
		names = append(names, name)
	}
	slices.Sort(names)

	gate := QualityGateResult{Status: "PASS", Checks: checks}
	for _, name := range names {
		if !checks[name] {
			gate.Status = "FAIL"
			gate.Reasons = append(gate.Reasons, fmt.Sprintf("%s check failed", name))
		}
	}
	return gate
}
