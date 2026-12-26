package harness

import (
	"errors"
	"fmt"
	"strings"
)

const roleHoldoutCheck = "independentRoleHoldout"

// VerifyRoleHoldoutForRelease deliberately runs after VerifyArtifact. Old reports
// remain readable, but their pooled scores are insufficient for a new release.
func VerifyRoleHoldoutForRelease(a EvalArtifact) error {
	if !isRoleDialogueV2(a.TaskFamily, a.FixtureSetID) {
		if a.TaskFamily == "role-dialogue" && a.TraceSummary.Evolution != nil {
			return errors.New("role-dialogue evolution requires the v2 fixture set")
		}
		return nil
	}
	if !a.QualityGate.Checks[roleHoldoutCheck] {
		return errors.New("role-dialogue-v2: missing or failed independentRoleHoldout; run staging again")
	}
	return roleHoldoutError(a.BaselineSummary, a.CandidateSummary, a.Pairwise)
}

func roleHoldoutError(base, cand StagingSideSummary, pairs PairwiseSummary) error {
	if base.HoldoutTotal <= 0 || base.HoldoutTotal != cand.HoldoutTotal || base.HoldoutErrors != 0 || cand.HoldoutErrors != 0 ||
		base.Total != cand.Total || base.Total != len(pairs.Cases) || base.Total <= base.HoldoutTotal {
		return errors.New("role-dialogue-v2: missing or incomplete independent holdout")
	}

	// Sum the signed six-decimal deltas before dividing. The sign of the sum
	// equals that of the mean without allowing floating-point ties to win.
	sums := make(map[string]int64)
	seen := make(map[string]bool)
	count := 0
	for _, c := range pairs.Cases {
		id := strings.TrimSpace(c.FixtureID)
		if id == "" || seen[id] {
			return errors.New("role-dialogue-v2: missing or repeated paired fixture")
		}
		seen[id] = true
		if !c.Holdout {
			continue
		}
		count++
		if c.BaselineError != "" || c.CandidateError != "" || !isFinite(c.CompositeDelta) || c.CompositeDelta < 0 || c.CompositeDelta > 1 {
			return errors.New("role-dialogue-v2: failed or regressed holdout pair")
		}
		for _, dim := range RoleDialogueV2Metrics {
			d, ok := c.MetricDelta[dim]
			if !ok || !isFinite(d) || d < -1 || d > 1 {
				return fmt.Errorf("role-dialogue-v2: invalid holdout %s delta", dim)
			}
			sums[dim] += scoreUnits(d)
		}
	}
	if count != base.HoldoutTotal {
		return errors.New("role-dialogue-v2: mismatched holdout case count")
	}
	if sums[MetricEmpathy] <= 0 {
		return errors.New("role-dialogue-v2: holdout empathy must strictly improve")
	}
	for _, dim := range RoleDialogueV2Metrics {
		if sums[dim] < 0 {
			return fmt.Errorf("role-dialogue-v2: holdout %s mean regressed", dim)
		}
	}
	return nil
}
