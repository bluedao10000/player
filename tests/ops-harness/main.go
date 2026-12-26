// Generate offline contract fixtures for the Ops parser. Synthetic responses
// exercise the real Go evaluator, serializer and verifier. Never upload these
// test artifacts to the release system.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"folio.local/apps/agent/harness"
	"os"
	"path/filepath"
	"strings"
)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func main() {
	if len(os.Args) != 2 {
		panic("usage: go run ./tests/ops-harness EMPTY_TEMP_DIRECTORY")
	}
	dir := os.Args[1]
	if len(must(os.ReadDir(dir))) != 0 {
		panic("use an empty test directory")
	}
	const root = "apps/agent/evals/harness/"
	m := must(harness.DecodeManifest(must(os.ReadFile(root + "propose-compose-role-dialogue-v2-manifest.json"))))
	set := must(harness.DecodeFixtureSet(must(os.ReadFile(root + "role-dialogue-v2.json"))))
	for _, scenario := range []string{"empathy", "voice", "pass", "holdout", "train-only", "equal", "technical"} {
		provider := harness.StagingProviderFunc(func(_ context.Context, r harness.StagingCompletionRequest, _ func(string) error) (harness.StagingCompletionResponse, error) {
			reply := harness.StagingCompletionResponse{Model: r.Model, TTFTMs: 10, TotalMs: 25}
			if r.TaskFamily == "role-dialogue-blind-judge" {
				voice, empathy := 0.8, 0.8
				if strings.Contains(r.Input, "FIXTURE_CAND") {
					empathy = 0.9
					if scenario == "holdout" && strings.HasPrefix(r.CaseID, "H2-") {
						voice = 0.73
					}
					if scenario == "train-only" && strings.HasPrefix(r.CaseID, "H2-") {
						empathy = 0.8
					}
					if scenario == "equal" || scenario == "empathy" && !strings.Contains(r.Input, "FIXTURE_CAND2") {
						empathy = 0.8
					}
					if scenario == "voice" && !strings.Contains(r.Input, "FIXTURE_CAND2") {
						voice = 0.71
					}
				}
				reply.Text = fmt.Sprintf(`{"voice":%.2f,"emotion":0.8,"empathy":%.2f,"characterConsistency":0.8,"liveliness":0.8}`, voice, empathy)
			} else {
				label := "FIXTURE_BASE"
				if strings.Contains(r.System, "Offline Candidate Strategy:") {
					if scenario == "technical" {
						return reply, errors.New("fixture: upstream unavailable")
					}
					label = "FIXTURE_CAND1"
					if strings.Contains(r.System, "_focus:") {
						label = "FIXTURE_CAND2"
					}
				}
				reply.Text = fmt.Sprintf(`{"mood":"calm","cue":"","line":"%s 好。" }`, label)
			}
			return reply, nil
		})
		rounds := 2
		if scenario == "equal" {
			rounds = 1
		}
		artifact := must(harness.EvaluateStaging(context.Background(), m, set, provider, harness.StagingEvalOptions{RunID: "srun-offline-test-" + scenario, Source: "staging", Model: "fixture", EvolutionRounds: rounds}))
		if err := harness.VerifyArtifact(artifact); err != nil {
			panic(err)
		}
		fmt.Println(scenario, artifact.TraceSummary.Evolution.StopReason)
		if err := os.WriteFile(filepath.Join(dir, scenario+".json"), must(json.Marshal(artifact)), 0600); err != nil {
			panic(err)
		}
	}
}
