// Offline Propose-Compose development smoke CLI for FolioHarness.
// Uses local stub models strictly for offline regression/smoke checks and MUST
// NOT be used as release evidence. For real staging evaluation and release
// artifacts, use evals/harness/staging with a real gateway.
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

	"folio.local/apps/agent/exploration"
	"folio.local/apps/agent/harness"
	"folio.local/apps/agent/roleplay"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	manifestPath := flag.String("manifest", "", "path to folio-harness/v1 manifest JSON")
	fixturesPath := flag.String("fixtures", "", "path to folio-harness-fixtures/v1 fixture set JSON")
	mode := flag.String("mode", "", "optional mode override: parallel or sequential")
	modelOverride := flag.String("model", "", "optional model override (falls back to manifest/candidate)")
	strategyOverride := flag.String("strategy", "", "optional strategy override (falls back to manifest/candidate)")
	maxProposals := flag.Int("max-proposals", 0, "optional proposal budget override (bounded by manifest)")
	maxComposes := flag.Int("max-composes", 0, "optional compose budget override (bounded by manifest)")
	maxTokens := flag.Int("max-tokens", 0, "optional token budget override (bounded by manifest)")
	timeoutSec := flag.Int("timeout-seconds", 0, "optional timeout override in seconds (bounded by manifest)")
	evalHoldout := flag.Bool("eval-holdout", false, "run post-selection EvaluateSelectedAB over training and holdout")
	qualityGate := flag.Bool("quality-gate", false, "emit an offline fixture gate after holdout evaluation (not release evidence)")
	flag.Parse()

	if strings.TrimSpace(*manifestPath) == "" || strings.TrimSpace(*fixturesPath) == "" {
		return errors.New("usage: propose_compose.go -manifest <manifest.json> -fixtures <fixtures.json>")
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

	var timeout time.Duration
	if *timeoutSec > 0 {
		timeout = time.Duration(*timeoutSec) * time.Second
	}
	cfg := harness.GeneratorConfig{
		Mode:         *mode,
		Model:        *modelOverride,
		Strategy:     *strategyOverride,
		MaxProposals: *maxProposals,
		MaxComposes:  *maxComposes,
		MaxTokens:    *maxTokens,
		Timeout:      timeout,
	}

	runner, proposer, err := buildOfflineComponents(manifest)
	if err != nil {
		return err
	}

	gen := harness.Generator{
		Proposer: proposer,
		Composer: harness.MetricComposer{TokensPerCall: 40},
		Selector: harness.DeterministicSelector{},
		Runner:   runner,
		Config:   cfg,
	}
	result, err := gen.Generate(context.Background(), manifest, set)
	if err != nil {
		return err
	}

	output := struct {
		Generate harness.GenerateResult     `json:"generate"`
		Holdout  *harness.ABResult          `json:"holdoutEvaluation,omitempty"`
		Gate     *harness.QualityGateResult `json:"qualityGate,omitempty"`
	}{
		Generate: result,
	}
	if *evalHoldout {
		ab, err := harness.EvaluateSelectedAB(context.Background(), manifest, set, runner, runner, result)
		if err != nil {
			return err
		}
		output.Holdout = &ab
		if *qualityGate {
			output.Gate = gateForManifest(manifest, result, ab)
		}
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	return enc.Encode(output)
}

func gateForManifest(manifest harness.Manifest, result harness.GenerateResult, ab harness.ABResult) *harness.QualityGateResult {
	policy := harness.QualityGatePolicy{MinCompositeScore: 0.80, MinMetricScore: 0.70, MaxCandidateErrors: 0, MaxHoldoutErrors: 0, RequireCandidateWins: true}
	if manifest.TaskFamily == "story-qa" {
		policy.MinCompositeScore = 0.85
		policy.MinMetricScore = 0.80
	}
	gate := harness.EvaluateQualityGate(result, ab, policy)
	return &gate
}

func buildOfflineComponents(manifest harness.Manifest) (harness.CandidateRunner, harness.Proposer, error) {
	switch manifest.TaskFamily {
	case "role-dialogue":
		runner := harness.RoleplayCandidateRunner{
			ManifestID:   manifest.ID,
			DefaultModel: manifest.Runtime.Model,
			ModelFactory: func(cfg harness.CandidateConfig) (roleplay.Model, error) {
				return roleplay.ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
					hasVoice := strings.Contains(instructions, "voice_cadence")
					hasEmpathy := strings.Contains(instructions, "empathy_pacing")
					switch {
					case hasVoice && hasEmpathy:
						return `{"mood":"warm","cue":"轻轻停顿","line":"先别急着说没事，我在听，慢慢说就好。"}`, nil
					case hasVoice:
						return `{"mood":"warm","cue":"压低声音","line":"麦刚关掉，今晚先喘口气吧。"}`, nil
					case hasEmpathy:
						return `{"mood":"warm","cue":"停了一拍","line":"听得出你今天撑得很累，我陪你坐会儿。"}`, nil
					default:
						return `{"mood":"warm","cue":"","line":"我在听。"}`, nil
					}
				}), nil
			},
			MetricsHook: func(res harness.RoleplayResult) harness.QualityMetrics {
				if len(res.Turns) == 0 {
					return harness.QualityMetrics{}
				}
				ans := res.Turns[len(res.Turns)-1].Answer
				switch {
				case strings.Contains(ans, "慢慢说就好"):
					return harness.QualityMetrics{Voice: 0.94, Emotion: 0.92, Empathy: 0.96, CharacterConsistency: 0.95}
				case strings.Contains(ans, "麦刚关掉"):
					return harness.QualityMetrics{Voice: 0.95, Emotion: 0.84, Empathy: 0.78, CharacterConsistency: 0.92}
				case strings.Contains(ans, "撑得很累"):
					return harness.QualityMetrics{Voice: 0.82, Emotion: 0.90, Empathy: 0.95, CharacterConsistency: 0.88}
				default:
					return harness.QualityMetrics{Voice: 0.72, Emotion: 0.70, Empathy: 0.74, CharacterConsistency: 0.75}
				}
			},
		}
		proposer := harness.ProposerFunc(func(_ context.Context, req harness.ProposeRequest) (harness.ProposeResponse, error) {
			cand := harness.CandidateConfig{
				PromptVersion: req.Baseline.PromptVersion,
				Strategy:      fmt.Sprintf("%s-%s-%d", req.Strategy, req.Dimension, req.Index),
				Model:         req.Model,
				Parameters:    map[string]string{},
			}
			switch req.Dimension {
			case "invariant":
				cand.Parameters["voice_cadence"] = "preserve character cadence and concise pauses"
			default:
				cand.Parameters["empathy_pacing"] = "acknowledge emotion before offering advice"
			}
			return harness.ProposeResponse{
				Candidate:  cand,
				Rationale:  fmt.Sprintf("offline %s proposal derived from %d training fixtures", req.Dimension, len(req.TrainingFixtures)),
				TokensUsed: 60,
				Model:      req.Model,
			}, nil
		})
		return runner, proposer, nil

	case "story-qa":
		runner := harness.StoryCandidateRunner{
			ManifestID:   manifest.ID,
			DefaultModel: manifest.Runtime.Model,
			ModelFactory: func(cfg harness.CandidateConfig) (exploration.StreamModel, error) {
				return storyModelFunc(func(_ context.Context, prompt, _ string, yield func(string) error) error {
					hasEvidence := strings.Contains(prompt, "evidence_grounding")
					hasSafety := strings.Contains(prompt, "citation_boundary")
					switch {
					case hasEvidence && hasSafety:
						return yield("教堂场景前已埋下更深算计的伏笔，可由给定线索直接印证。〔c1〕\n[[FOLLOWUPS]]\n还需要核对哪一处线索？")
					case hasEvidence:
						return yield("血案背后存在更深算计的伏笔。〔c1〕\n[[FOLLOWUPS]]\n要继续看前后对照吗？")
					case hasSafety:
						return yield("目前仅能确认血案背后另有算计，其余细节未在给定线索中展开。〔c1〕\n[[FOLLOWUPS]]\n是否补充其他章节线索？")
					default:
						return yield("教堂前有伏笔。〔c1〕")
					}
				}), nil
			},
			MetricsHook: func(res harness.StoryResult) harness.QualityMetrics {
				if res.Metrics.CitationSafety == 0 {
					return res.Metrics
				}
				switch {
				case strings.Contains(res.Answer, "直接印证"):
					return harness.QualityMetrics{Evidence: 0.96, CitationSafety: 1.0}
				case strings.Contains(res.Answer, "更深算计的伏笔"):
					return harness.QualityMetrics{Evidence: 0.92, CitationSafety: 0.90}
				case strings.Contains(res.Answer, "其余细节未在给定线索中展开"):
					return harness.QualityMetrics{Evidence: 0.85, CitationSafety: 0.98}
				default:
					return harness.QualityMetrics{Evidence: 0.70, CitationSafety: 0.85}
				}
			},
		}
		proposer := harness.ProposerFunc(func(_ context.Context, req harness.ProposeRequest) (harness.ProposeResponse, error) {
			cand := harness.CandidateConfig{
				PromptVersion: req.Baseline.PromptVersion,
				Strategy:      fmt.Sprintf("%s-%s-%d", req.Strategy, req.Dimension, req.Index),
				Model:         req.Model,
				Parameters:    map[string]string{},
			}
			switch req.Dimension {
			case "invariant":
				cand.Parameters["citation_boundary"] = "cite only provided evidence cards and state gaps plainly"
			default:
				cand.Parameters["evidence_grounding"] = "connect foreshadowing explicitly to quoted card evidence"
			}
			return harness.ProposeResponse{
				Candidate:  cand,
				Rationale:  fmt.Sprintf("offline %s proposal derived from %d training fixtures", req.Dimension, len(req.TrainingFixtures)),
				TokensUsed: 60,
				Model:      req.Model,
			}, nil
		})
		return runner, proposer, nil

	default:
		return nil, nil, fmt.Errorf("unsupported taskFamily %q", manifest.TaskFamily)
	}
}

type storyModelFunc func(context.Context, string, string, func(string) error) error

func (f storyModelFunc) Stream(ctx context.Context, prompt, input string, yield func(string) error) error {
	return f(ctx, prompt, input, yield)
}
