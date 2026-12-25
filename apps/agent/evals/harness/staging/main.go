// Staging pairwise evaluation CLI for FolioHarness.
// Fails closed unless a real OpenAI-compatible or Magpie gateway is configured
// via staging-scoped environment variables (FOLIO_HARNESS_STAGING_* or
// MAGPIE_STAGING_*). Never uses canned offline models and never writes API keys
// to artifacts or logs.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"folio.local/apps/agent/harness"
)

const (
	maxEvolutionRounds       = 3
	defaultStagingEvalBudget = 450 * time.Second // slightly shorter than evaluate.sh's 480s outer timeout
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	manifestPath := flag.String("manifest", "", "path to fixed folio-harness/v1 manifest JSON")
	fixturesPath := flag.String("fixtures", "", "path to fixed folio-harness-fixtures/v1 fixture set JSON")
	candidatePath := flag.String("candidate", "", "optional path to CandidateConfig JSON (defaults to manifest.candidate)")
	outPath := flag.String("out", "", "optional file path to write immutable EvalArtifact JSON (defaults to stdout)")
	runID := flag.String("run-id", "", "optional explicit runId override")
	evolutionRounds := flag.Int("evolution-rounds", 0, "optional evolution round budget (0 disables evolution; 1..3 total rounds including seed)")
	flag.Parse()

	if strings.TrimSpace(*manifestPath) == "" || strings.TrimSpace(*fixturesPath) == "" {
		return errors.New("usage: staging_eval -manifest <manifest.json> -fixtures <fixtures.json> [-candidate <candidate.json>] [-evolution-rounds 0..3] [-out <artifact.json>]")
	}
	if err := validateEvolutionRounds(*evolutionRounds); err != nil {
		return err
	}

	gatewayCfg, err := harness.LoadStagingGatewayConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	provider, err := harness.NewHTTPStagingProvider(gatewayCfg)
	if err != nil {
		return err
	}

	manifestRaw, err := os.ReadFile(*manifestPath)
	if err != nil {
		return err
	}
	manifest, err := harness.DecodeManifest(manifestRaw)
	if err != nil {
		return err
	}
	fixturesRaw, err := os.ReadFile(*fixturesPath)
	if err != nil {
		return err
	}
	set, err := harness.DecodeFixtureSet(fixturesRaw)
	if err != nil {
		return err
	}

	var selectedCfg *harness.CandidateConfig
	if strings.TrimSpace(*candidatePath) != "" {
		raw, err := os.ReadFile(*candidatePath)
		if err != nil {
			return err
		}
		cfg, err := decodeCandidateConfigFile(raw)
		if err != nil {
			return fmt.Errorf("decode candidate config: %w", err)
		}
		selectedCfg = cfg
	}

	ctx, cancel := context.WithTimeout(context.Background(), defaultStagingEvalBudget)
	defer cancel()

	artifact, err := harness.EvaluateStaging(ctx, manifest, set, provider, harness.StagingEvalOptions{
		RunID:           *runID,
		Source:          "staging",
		Model:           gatewayCfg.Model,
		SelectedConfig:  selectedCfg,
		EvolutionRounds: *evolutionRounds,
	})
	if err != nil {
		return err
	}

	encoded, err := json.MarshalIndent(artifact, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')

	if strings.TrimSpace(*outPath) != "" {
		if err := os.WriteFile(*outPath, encoded, 0o600); err != nil {
			return err
		}
		return nil
	}
	_, err = os.Stdout.Write(encoded)
	return err
}

func decodeCandidateConfigFile(raw []byte) (*harness.CandidateConfig, error) {
	var envelope struct {
		Generate *struct {
			Selected *struct {
				Config *harness.CandidateConfig `json:"config"`
			} `json:"selected"`
		} `json:"generate"`
		Selected *struct {
			Config *harness.CandidateConfig `json:"config"`
		} `json:"selected"`
		Config *harness.CandidateConfig `json:"config"`
	}
	if err := json.Unmarshal(raw, &envelope); err == nil {
		if envelope.Generate != nil && envelope.Generate.Selected != nil && envelope.Generate.Selected.Config != nil {
			return envelope.Generate.Selected.Config, nil
		}
		if envelope.Selected != nil && envelope.Selected.Config != nil {
			return envelope.Selected.Config, nil
		}
		if envelope.Config != nil {
			return envelope.Config, nil
		}
	}
	var cfg harness.CandidateConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, err
	}
	if strings.TrimSpace(cfg.PromptVersion) == "" && strings.TrimSpace(cfg.Strategy) == "" && len(cfg.Parameters) == 0 {
		return nil, errors.New("candidate config is empty")
	}
	return &cfg, nil
}

func validateEvolutionRounds(rounds int) error {
	if rounds < 0 || rounds > maxEvolutionRounds {
		return fmt.Errorf("staging_eval: -evolution-rounds must be between 0 and %d, got %d", maxEvolutionRounds, rounds)
	}
	return nil
}
