// Render only a verified, passing staging strategy for the reader's read-only mount.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"folio.local/apps/agent/harness"
)

func main() {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "failed to read staging artifact")
		os.Exit(1)
	}
	suffix, err := renderArtifact(raw)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Print(suffix)
}

func renderArtifact(raw []byte) (string, error) {
	var a harness.EvalArtifact
	if err := json.Unmarshal(raw, &a); err != nil {
		return "", errors.New("invalid or gated staging artifact")
	}
	if err := harness.VerifyArtifact(a); err != nil ||
		a.Source != "staging" || a.StagingStatus != "PASS" || a.QualityGate.Status != "PASS" ||
		harness.StableCandidateID(a.ManifestID, a.CandidateConfig) != a.SelectedCandidateID ||
		len(a.CandidateConfig.Parameters) == 0 {
		return "", errors.New("invalid or gated staging artifact")
	}
	if err := harness.VerifyRoleHoldoutForRelease(a); err != nil {
		return "", err
	}
	if err := verifyRenderEvolutionGate(a); err != nil {
		return "", err
	}
	prompt, err := harness.ApplyCandidatePrompt("base", a.CandidateConfig)
	if err != nil {
		return "", err
	}
	return strings.TrimPrefix(prompt, "base"), nil
}

func verifyRenderEvolutionGate(a harness.EvalArtifact) error {
	evo := a.TraceSummary.Evolution
	if evo == nil {
		// Legacy non-evolution artifact: remain compatible, reject stray evolutionPassed flag.
		if _, exists := a.QualityGate.Checks["evolutionPassed"]; exists {
			return errors.New("unexpected evolutionPassed check on non-evolution artifact")
		}
		return nil
	}
	if evo.StopReason != harness.EvolutionStopPassed {
		return fmt.Errorf("evolution stopReason %q is not renderable", evo.StopReason)
	}
	if passed, ok := a.QualityGate.Checks["evolutionPassed"]; !ok || !passed {
		return errors.New("qualityGate.checks.evolutionPassed must be true")
	}
	if len(evo.Rounds) == 0 || evo.Rounds[len(evo.Rounds)-1].CandidateID != a.SelectedCandidateID {
		return errors.New("selectedCandidateId does not match final evolution round")
	}
	if a.BaselineSummary.HoldoutTotal <= 0 || a.CandidateSummary.HoldoutTotal <= 0 ||
		a.CandidateSummary.HoldoutErrors != 0 || a.TraceSummary.HoldoutTraces <= 0 {
		return errors.New("evolution artifact missing passing final holdout")
	}
	if evaluated, ok := a.QualityGate.Checks["holdoutEvaluated"]; ok && !evaluated {
		return errors.New("evolution artifact holdoutEvaluated check is false")
	}
	return nil
}
