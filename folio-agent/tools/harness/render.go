// Render only a verified, passing staging strategy for the reader's read-only mount.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"folio.local/agent/harness"
)

func main() {
	var a harness.EvalArtifact
	if json.NewDecoder(os.Stdin).Decode(&a) != nil || harness.VerifyArtifact(a) != nil ||
		a.Source != "staging" || a.StagingStatus != "PASS" || a.QualityGate.Status != "PASS" ||
		harness.StableCandidateID(a.ManifestID, a.CandidateConfig) != a.SelectedCandidateID ||
		len(a.CandidateConfig.Parameters) == 0 {
		fmt.Fprintln(os.Stderr, "invalid or gated staging artifact")
		os.Exit(1)
	}
	prompt, err := harness.ApplyCandidatePrompt("base", a.CandidateConfig)
	if err != nil {
		os.Exit(1)
	}
	fmt.Print(strings.TrimPrefix(prompt, "base"))
}
