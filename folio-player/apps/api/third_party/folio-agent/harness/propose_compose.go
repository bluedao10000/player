package harness

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

// Proposer generates candidate configuration proposals strictly from training
// fixtures, redacted training traces, and training-only evaluation results.
type Proposer interface {
	Propose(ctx context.Context, req ProposeRequest) (ProposeResponse, error)
}

type ProposerFunc func(context.Context, ProposeRequest) (ProposeResponse, error)

func (f ProposerFunc) Propose(ctx context.Context, req ProposeRequest) (ProposeResponse, error) {
	return f(ctx, req)
}

// Composer synthesizes one candidate configuration from valid evaluated
// proposals and training metrics across all observed dimensions.
type Composer interface {
	Compose(ctx context.Context, req ComposeRequest) (ComposeResponse, error)
}

type ComposerFunc func(context.Context, ComposeRequest) (ComposeResponse, error)

func (f ComposerFunc) Compose(ctx context.Context, req ComposeRequest) (ComposeResponse, error) {
	return f(ctx, req)
}

// Selector chooses one winning candidate from the evaluated training pool.
type Selector interface {
	Select(ctx context.Context, req SelectRequest) (SelectDecision, error)
}

type SelectorFunc func(context.Context, SelectRequest) (SelectDecision, error)

func (f SelectorFunc) Select(ctx context.Context, req SelectRequest) (SelectDecision, error) {
	return f(ctx, req)
}

// GeneratorConfig controls offline Propose-Compose execution. Model, strategy,
// proposal/compose counts, max tokens, and timeout come from CandidateConfig,
// the manifest, or explicit fields here rather than hardcoded vendor defaults.
type GeneratorConfig struct {
	Mode             string             `json:"mode,omitempty"`
	Model            string             `json:"model,omitempty"`
	Strategy         string             `json:"strategy,omitempty"`
	Baseline         *CandidateConfig   `json:"baseline,omitempty"`
	Dimensions       []string           `json:"dimensions,omitempty"`
	MaxProposals     int                `json:"maxProposals,omitempty"`
	MaxComposes      int                `json:"maxComposes,omitempty"`
	MaxTokens        int                `json:"maxTokens,omitempty"`
	Timeout          time.Duration      `json:"timeout,omitempty"`
	MetricDimensions []string           `json:"metricDimensions,omitempty"`
	MetricWeights    map[string]float64 `json:"metricWeights,omitempty"`
	Now              func() time.Time   `json:"-"`
}

// ResolvedGeneratorConfig is the normalized, canonical configuration used for
// deterministic compose run IDs and bounded execution.
type ResolvedGeneratorConfig struct {
	Mode             string             `json:"mode"`
	Model            string             `json:"model"`
	Strategy         string             `json:"strategy"`
	Dimensions       []string           `json:"dimensions"`
	MaxProposals     int                `json:"maxProposals"`
	MaxComposes      int                `json:"maxComposes"`
	MaxTokens        int                `json:"maxTokens"`
	TimeoutMs        int64              `json:"timeoutMs"`
	TimeoutSeconds   int                `json:"timeoutSeconds"`
	MetricDimensions []string           `json:"metricDimensions"`
	MetricWeights    map[string]float64 `json:"metricWeights,omitempty"`
}

// BudgetUsage tracks bounded proposal, compose, token, and wall-clock usage.
type BudgetUsage struct {
	ProposalsUsed  int    `json:"proposalsUsed"`
	MaxProposals   int    `json:"maxProposals"`
	ComposesUsed   int    `json:"composesUsed"`
	MaxComposes    int    `json:"maxComposes"`
	TokensUsed     int    `json:"tokensUsed"`
	MaxTokens      int    `json:"maxTokens"`
	ElapsedMs      int64  `json:"elapsedMs"`
	TimeoutMs      int64  `json:"timeoutMs"`
	TimeoutSeconds int    `json:"timeoutSeconds"`
	Exhausted      bool   `json:"exhausted"`
	ExhaustReason  string `json:"exhaustReason,omitempty"`
}

// ProposeRequest is the strictly isolated training-only evidence passed to a
// Proposer. Holdout fixtures, holdout traces, and holdout evaluations are never
// included.
type ProposeRequest struct {
	ProposalID         string          `json:"proposalId"`
	ComposeRunID       string          `json:"composeRunId"`
	ManifestID         string          `json:"manifestId"`
	ParentManifestID   string          `json:"parentManifestId"`
	TaskFamily         string          `json:"taskFamily"`
	Seed               uint64          `json:"seed"`
	Round              int             `json:"round"`
	Index              int             `json:"index"`
	Dimension          string          `json:"dimension"`
	Model              string          `json:"model"`
	Strategy           string          `json:"strategy"`
	Baseline           CandidateConfig `json:"baseline"`
	CurrentBest        CandidateConfig `json:"currentBest"`
	TrainingFixtures   []Fixture       `json:"trainingFixtures"`
	TrainingTraces     []Trace         `json:"trainingTraces,omitempty"`
	TrainingEvaluation *Evaluation     `json:"trainingEvaluation,omitempty"`
	PriorEvaluation    *Evaluation     `json:"priorEvaluation,omitempty"`
	PriorProposals     []ProposalEntry `json:"priorProposals,omitempty"`
	BudgetRemaining    BudgetUsage     `json:"budgetRemaining"`
}

type ProposeResponse struct {
	Candidate  CandidateConfig `json:"candidate"`
	Rationale  string          `json:"rationale,omitempty"`
	KeepBase   bool            `json:"keepBase,omitempty"`
	TokensUsed int             `json:"tokensUsed,omitempty"`
	Model      string          `json:"model,omitempty"`
	ReceiptID  string          `json:"receiptId,omitempty"`
}

type ProposalEntry struct {
	ProposalID        string              `json:"proposalId"`
	CandidateID       string              `json:"candidateId,omitempty"`
	ParentCandidateID string              `json:"parentCandidateId"`
	Round             int                 `json:"round"`
	Index             int                 `json:"index"`
	Dimension         string              `json:"dimension"`
	Status            string              `json:"status"`
	KeepBase          bool                `json:"keepBase,omitempty"`
	Fallback          bool                `json:"fallback,omitempty"`
	Candidate         CandidateConfig     `json:"candidate,omitempty"`
	Rationale         string              `json:"rationale,omitempty"`
	Error             string              `json:"error,omitempty"`
	TokensUsed        int                 `json:"tokensUsed,omitempty"`
	Evaluated         *EvaluatedCandidate `json:"evaluated,omitempty"`
}

type ComposeRequest struct {
	ComposeID        string             `json:"composeId"`
	ComposeRunID     string             `json:"composeRunId"`
	ManifestID       string             `json:"manifestId"`
	TaskFamily       string             `json:"taskFamily"`
	Seed             uint64             `json:"seed"`
	Round            int                `json:"round"`
	Index            int                `json:"index"`
	Model            string             `json:"model"`
	Strategy         string             `json:"strategy"`
	Baseline         EvaluatedCandidate `json:"baseline"`
	CurrentBest      EvaluatedCandidate `json:"currentBest"`
	Proposals        []ProposalEntry    `json:"proposals"`
	TrainingFixtures []Fixture          `json:"trainingFixtures"`
	Dimensions       []string           `json:"dimensions"`
	Weights          map[string]float64 `json:"weights,omitempty"`
	BudgetRemaining  BudgetUsage        `json:"budgetRemaining"`
}

type ComposeResponse struct {
	Candidate         CandidateConfig `json:"candidate"`
	SourceProposalIDs []string        `json:"sourceProposalIds,omitempty"`
	Rationale         string          `json:"rationale,omitempty"`
	KeepBase          bool            `json:"keepBase,omitempty"`
	TokensUsed        int             `json:"tokensUsed,omitempty"`
	Model             string          `json:"model,omitempty"`
	ReceiptID         string          `json:"receiptId,omitempty"`
}

type ComposeEntry struct {
	ComposeID         string              `json:"composeId"`
	CandidateID       string              `json:"candidateId,omitempty"`
	SourceProposalIDs []string            `json:"sourceProposalIds,omitempty"`
	Round             int                 `json:"round"`
	Index             int                 `json:"index"`
	Status            string              `json:"status"`
	KeepBase          bool                `json:"keepBase,omitempty"`
	Fallback          bool                `json:"fallback,omitempty"`
	Candidate         CandidateConfig     `json:"candidate,omitempty"`
	Rationale         string              `json:"rationale,omitempty"`
	Error             string              `json:"error,omitempty"`
	TokensUsed        int                 `json:"tokensUsed,omitempty"`
	Evaluated         *EvaluatedCandidate `json:"evaluated,omitempty"`
}

type SelectRequest struct {
	ComposeRunID    string               `json:"composeRunId"`
	ManifestID      string               `json:"manifestId"`
	TaskFamily      string               `json:"taskFamily"`
	Seed            uint64               `json:"seed"`
	Model           string               `json:"model"`
	Strategy        string               `json:"strategy"`
	Baseline        EvaluatedCandidate   `json:"baseline"`
	Candidates      []EvaluatedCandidate `json:"candidates"`
	Dimensions      []string             `json:"dimensions"`
	Weights         map[string]float64   `json:"weights,omitempty"`
	BudgetRemaining BudgetUsage          `json:"budgetRemaining"`
}

type SelectDecision struct {
	SelectedCandidateID string          `json:"selectedCandidateId"`
	SelectedLabel       string          `json:"selectedLabel,omitempty"`
	Rationale           string          `json:"rationale,omitempty"`
	Ranking             []CandidateRank `json:"ranking,omitempty"`
	Fallback            bool            `json:"fallback,omitempty"`
	FallbackReason      string          `json:"fallbackReason,omitempty"`
	TokensUsed          int             `json:"tokensUsed,omitempty"`
}

// GenerateResult captures the complete offline Propose-Compose-Select output
// along with its unified folio-trace/v1 trace.
type GenerateResult struct {
	ManifestID   string                  `json:"manifestId"`
	ComposeRunID string                  `json:"composeRunId"`
	Config       ResolvedGeneratorConfig `json:"config"`
	Baseline     EvaluatedCandidate      `json:"baseline"`
	Selected     EvaluatedCandidate      `json:"selected"`
	Proposals    []ProposalEntry         `json:"proposals"`
	Composes     []ComposeEntry          `json:"composes"`
	Selection    SelectDecision          `json:"selection"`
	Budget       BudgetUsage             `json:"budget"`
	FellBack     bool                    `json:"fellBack"`
	Trace        Trace                   `json:"trace"`
}

// MarshalJSON deep-copies and redacts sensitive values across the entire
// GenerateResult output (including Proposals, Composes, Baseline, and Selected
// candidate configs) without mutating in-memory structs used internally by
// EvaluateSelectedAB or StableCandidateID.
func (r GenerateResult) MarshalJSON() ([]byte, error) {
	type alias GenerateResult
	return json.Marshal(alias(redactGenerateResult(r)))
}

func redactGenerateResult(r GenerateResult) GenerateResult {
	out := r
	out.ManifestID = redactText(r.ManifestID)
	out.ComposeRunID = redactText(r.ComposeRunID)
	out.Config = redactResolvedGeneratorConfig(r.Config)
	out.Baseline = redactEvaluatedCandidate(r.Baseline)
	out.Selected = redactEvaluatedCandidate(r.Selected)
	if r.Proposals != nil {
		out.Proposals = make([]ProposalEntry, len(r.Proposals))
		for i, p := range r.Proposals {
			p.ProposalID = redactText(p.ProposalID)
			p.CandidateID = redactText(p.CandidateID)
			p.ParentCandidateID = redactText(p.ParentCandidateID)
			p.Dimension = redactText(p.Dimension)
			p.Status = redactText(p.Status)
			p.Candidate = redactCandidateConfig(p.Candidate)
			p.Rationale = stripGraderVerdictText(p.Rationale)
			p.Error = stripGraderVerdictText(p.Error)
			if p.Evaluated != nil {
				copied := redactEvaluatedCandidate(*p.Evaluated)
				p.Evaluated = &copied
			}
			out.Proposals[i] = p
		}
	}
	if r.Composes != nil {
		out.Composes = make([]ComposeEntry, len(r.Composes))
		for i, c := range r.Composes {
			c.ComposeID = redactText(c.ComposeID)
			c.CandidateID = redactText(c.CandidateID)
			c.SourceProposalIDs = redactStrings(c.SourceProposalIDs)
			c.Status = redactText(c.Status)
			c.Candidate = redactCandidateConfig(c.Candidate)
			c.Rationale = stripGraderVerdictText(c.Rationale)
			c.Error = stripGraderVerdictText(c.Error)
			if c.Evaluated != nil {
				copied := redactEvaluatedCandidate(*c.Evaluated)
				c.Evaluated = &copied
			}
			out.Composes[i] = c
		}
	}
	out.Selection = redactSelectDecision(r.Selection)
	out.Budget.ExhaustReason = redactText(r.Budget.ExhaustReason)
	out.Trace = CloneTrace(r.Trace)
	return out
}

func redactResolvedGeneratorConfig(cfg ResolvedGeneratorConfig) ResolvedGeneratorConfig {
	out := cfg
	out.Mode = redactText(cfg.Mode)
	out.Model = redactText(cfg.Model)
	out.Strategy = redactText(cfg.Strategy)
	out.Dimensions = redactStrings(cfg.Dimensions)
	out.MetricDimensions = redactStrings(cfg.MetricDimensions)
	if cfg.MetricWeights != nil {
		weights := make(map[string]float64, len(cfg.MetricWeights))
		for k, v := range cfg.MetricWeights {
			weights[redactText(k)] = v
		}
		out.MetricWeights = weights
	}
	return out
}

func redactCandidateConfig(cfg CandidateConfig) CandidateConfig {
	out := CandidateConfig{
		PromptVersion: redactText(cfg.PromptVersion),
		Strategy:      redactText(cfg.Strategy),
		Model:         redactText(cfg.Model),
	}
	if cfg.Parameters != nil {
		out.Parameters = make(map[string]string, len(cfg.Parameters))
		for k, v := range cfg.Parameters {
			rk := redactText(k)
			if isSensitiveParameterKey(k) {
				out.Parameters[rk] = "[REDACTED]"
			} else {
				out.Parameters[rk] = redactText(v)
			}
		}
	}
	return out
}

func redactEvaluatedCandidate(c EvaluatedCandidate) EvaluatedCandidate {
	out := cloneEvaluatedCandidate(c)
	out.Label = redactText(c.Label)
	out.Origin = redactText(c.Origin)
	out.CandidateID = redactText(c.CandidateID)
	out.Config = redactCandidateConfig(c.Config)
	out.Evaluation.CandidateID = redactText(c.Evaluation.CandidateID)
	out.Evaluation.Summary.CandidateID = redactText(c.Evaluation.Summary.CandidateID)
	for i := range out.Evaluation.Cases {
		out.Evaluation.Cases[i].CandidateID = redactText(out.Evaluation.Cases[i].CandidateID)
		out.Evaluation.Cases[i].FixtureID = redactText(out.Evaluation.Cases[i].FixtureID)
		out.Evaluation.Cases[i].Error = redactText(out.Evaluation.Cases[i].Error)
		out.Evaluation.Cases[i].Trace = CloneTrace(out.Evaluation.Cases[i].Trace)
	}
	return out
}

func redactSelectDecision(d SelectDecision) SelectDecision {
	out := d
	out.SelectedCandidateID = redactText(d.SelectedCandidateID)
	out.SelectedLabel = redactText(d.SelectedLabel)
	out.Rationale = stripGraderVerdictText(d.Rationale)
	out.FallbackReason = stripGraderVerdictText(d.FallbackReason)
	if d.Ranking != nil {
		ranks := cloneCandidateRanks(d.Ranking)
		for i := range ranks {
			ranks[i].CandidateID = redactText(ranks[i].CandidateID)
			ranks[i].Label = redactText(ranks[i].Label)
			ranks[i].Origin = redactText(ranks[i].Origin)
		}
		out.Ranking = ranks
	}
	return out
}

// Generator orchestrates Harness²-style offline Propose-Compose-Select using
// injectable interfaces and bounded budgets without touching holdout data.
type Generator struct {
	Proposer        Proposer
	Composer        Composer
	Selector        Selector
	Runner          CandidateRunner
	BaselineRunner  CandidateRunner
	Config          GeneratorConfig
	PriorEvaluation *Evaluation
	PriorTraces     []Trace
}

// ResolveGeneratorConfig validates and merges manifest defaults with explicit
// GeneratorConfig overrides. Manifest budgets remain hard upper bounds.
func ResolveGeneratorConfig(manifest Manifest, cfg GeneratorConfig) (ResolvedGeneratorConfig, error) {
	if err := manifest.Validate(); err != nil {
		return ResolvedGeneratorConfig{}, err
	}
	spec := manifest.ProposeCompose
	mode := strings.ToLower(strings.TrimSpace(cfg.Mode))
	if mode == "" && spec != nil {
		mode = strings.ToLower(strings.TrimSpace(spec.Mode))
	}
	if mode == "" {
		mode = "parallel"
	}
	if mode != "parallel" && mode != "sequential" {
		return ResolvedGeneratorConfig{}, fmt.Errorf("generator: unsupported mode %q", mode)
	}

	model := strings.TrimSpace(cfg.Model)
	if model == "" {
		model = strings.TrimSpace(manifest.Candidate.Model)
	}
	if model == "" && spec != nil {
		model = strings.TrimSpace(spec.Model)
	}
	if model == "" {
		model = strings.TrimSpace(manifest.Runtime.Model)
	}
	if model == "" {
		return ResolvedGeneratorConfig{}, errors.New("generator: model must be configured via CandidateConfig, GeneratorConfig, or manifest")
	}

	strategy := strings.TrimSpace(cfg.Strategy)
	if strategy == "" {
		strategy = strings.TrimSpace(manifest.Candidate.Strategy)
	}
	if strategy == "" && spec != nil {
		strategy = strings.TrimSpace(spec.Strategy)
	}
	if strategy == "" {
		return ResolvedGeneratorConfig{}, errors.New("generator: strategy is required")
	}

	rawDims := cfg.Dimensions
	if len(rawDims) == 0 && spec != nil {
		rawDims = spec.Dimensions
	}
	if len(rawDims) == 0 {
		rawDims = []string{"invariant", "domain"}
	}
	dims := make([]string, 0, len(rawDims))
	seenDims := make(map[string]bool, len(rawDims))
	for _, d := range rawDims {
		norm := strings.ToLower(strings.TrimSpace(d))
		if norm == "" {
			return ResolvedGeneratorConfig{}, errors.New("generator: dimensions cannot contain empty values")
		}
		if seenDims[norm] {
			return ResolvedGeneratorConfig{}, fmt.Errorf("generator: duplicate dimension %q", d)
		}
		seenDims[norm] = true
		dims = append(dims, norm)
	}

	if cfg.MaxProposals < 0 {
		return ResolvedGeneratorConfig{}, errors.New("generator: maxProposals cannot be negative")
	}
	maxProposals := cfg.MaxProposals
	if maxProposals == 0 {
		if manifest.Budget.MaxProposals > 0 {
			maxProposals = manifest.Budget.MaxProposals
		} else {
			maxProposals = len(dims)
		}
	} else if manifest.Budget.MaxProposals > 0 && maxProposals > manifest.Budget.MaxProposals {
		return ResolvedGeneratorConfig{}, fmt.Errorf("generator: maxProposals %d exceeds manifest budget %d", maxProposals, manifest.Budget.MaxProposals)
	}

	if cfg.MaxComposes < 0 {
		return ResolvedGeneratorConfig{}, errors.New("generator: maxComposes cannot be negative")
	}
	maxComposes := cfg.MaxComposes
	if maxComposes == 0 {
		if manifest.Budget.MaxComposes > 0 {
			maxComposes = manifest.Budget.MaxComposes
		} else {
			maxComposes = 1
		}
	} else if manifest.Budget.MaxComposes > 0 && maxComposes > manifest.Budget.MaxComposes {
		return ResolvedGeneratorConfig{}, fmt.Errorf("generator: maxComposes %d exceeds manifest budget %d", maxComposes, manifest.Budget.MaxComposes)
	}

	if cfg.MaxTokens < 0 {
		return ResolvedGeneratorConfig{}, errors.New("generator: maxTokens cannot be negative")
	}
	maxTokens := cfg.MaxTokens
	if maxTokens == 0 {
		maxTokens = manifest.Budget.MaxTokens
	} else if maxTokens > manifest.Budget.MaxTokens {
		return ResolvedGeneratorConfig{}, fmt.Errorf("generator: maxTokens %d exceeds manifest budget %d", maxTokens, manifest.Budget.MaxTokens)
	}

	if cfg.Timeout < 0 {
		return ResolvedGeneratorConfig{}, errors.New("generator: timeout cannot be negative")
	}
	manifestTimeout := time.Duration(manifest.Budget.TimeoutSeconds) * time.Second
	timeout := cfg.Timeout
	if timeout == 0 {
		timeout = manifestTimeout
	} else if timeout > manifestTimeout {
		return ResolvedGeneratorConfig{}, fmt.Errorf("generator: timeout %s exceeds manifest budget %s", timeout, manifestTimeout)
	}
	timeoutSeconds := int(math.Ceil(timeout.Seconds()))
	if timeoutSeconds <= 0 {
		timeoutSeconds = 1
	}

	rawMetricDims := cfg.MetricDimensions
	if len(rawMetricDims) == 0 && spec != nil {
		rawMetricDims = spec.Metrics
	}
	var metricDims []string
	if len(rawMetricDims) == 0 {
		metricDims = append([]string(nil), AllMetricDimensions...)
	} else {
		seen := make(map[string]bool, len(rawMetricDims))
		for _, m := range rawMetricDims {
			canon, ok := NormalizeMetricName(m)
			if !ok {
				return ResolvedGeneratorConfig{}, fmt.Errorf("generator: unknown metric dimension %q", m)
			}
			if seen[canon] {
				return ResolvedGeneratorConfig{}, fmt.Errorf("generator: duplicate metric dimension %q", m)
			}
			seen[canon] = true
			metricDims = append(metricDims, canon)
		}
	}

	rawWeights := cfg.MetricWeights
	if len(rawWeights) == 0 && spec != nil {
		rawWeights = spec.Weights
	}
	var weights map[string]float64
	if len(rawWeights) > 0 {
		weights = make(map[string]float64, len(rawWeights))
		for k, w := range rawWeights {
			canon, ok := NormalizeMetricName(k)
			if !ok {
				return ResolvedGeneratorConfig{}, fmt.Errorf("generator: unknown metric weight %q", k)
			}
			if !isFiniteNonNegative(w) {
				return ResolvedGeneratorConfig{}, fmt.Errorf("generator: weight for %q must be finite and non-negative", k)
			}
			weights[canon] = w
		}
	}

	return ResolvedGeneratorConfig{
		Mode:             mode,
		Model:            model,
		Strategy:         strategy,
		Dimensions:       dims,
		MaxProposals:     maxProposals,
		MaxComposes:      maxComposes,
		MaxTokens:        maxTokens,
		TimeoutMs:        timeout.Milliseconds(),
		TimeoutSeconds:   timeoutSeconds,
		MetricDimensions: metricDims,
		MetricWeights:    weights,
	}, nil
}

// Generate runs the bounded offline Propose-Compose-Select cycle on training
// fixtures only. Holdout fixtures are never passed to Proposer, Composer, or
// Selector and are never modified.
func (g Generator) Generate(ctx context.Context, manifest Manifest, set FixtureSet) (GenerateResult, error) {
	if err := manifest.ValidateFixtureSet(set); err != nil {
		return GenerateResult{}, err
	}
	if g.Proposer == nil {
		return GenerateResult{}, errors.New("generator: proposer is required")
	}
	if g.Composer == nil {
		return GenerateResult{}, errors.New("generator: composer is required")
	}
	if g.Runner == nil {
		return GenerateResult{}, errors.New("generator: runner is required")
	}
	if len(set.Fixtures) > manifest.Budget.MaxCases {
		return GenerateResult{}, fmt.Errorf("generator: training fixture count %d exceeds maxCases %d", len(set.Fixtures), manifest.Budget.MaxCases)
	}
	resolved, err := ResolveGeneratorConfig(manifest, g.Config)
	if err != nil {
		return GenerateResult{}, err
	}

	nowFn := g.Config.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	startTime := nowFn()

	trainingBefore := fixtureSliceDigest(set.Fixtures)
	holdoutBefore := fixtureSliceDigest(set.Holdout)
	holdoutFilter := NewHoldoutFilter(manifest, set)

	// Deep-copy training fixtures once; holdout fixtures never enter the loop.
	trainingFixtures := cloneFixtures(set.Fixtures)
	trainingHash := TrainingFixturesHash(trainingFixtures)
	composeRunID := StableComposeRunID(manifest, set, resolved)

	baselineConfig := cloneCandidateConfig(manifest.Candidate)
	if g.Config.Baseline != nil {
		baselineConfig = cloneCandidateConfig(*g.Config.Baseline)
	}
	if strings.TrimSpace(baselineConfig.Model) == "" {
		baselineConfig.Model = resolved.Model
	}
	if err := validateProposedCandidate(baselineConfig, holdoutFilter); err != nil {
		return GenerateResult{}, fmt.Errorf("generator: invalid baseline config: %w", err)
	}
	baselineCandidateID := StableCandidateID(manifest.ID, baselineConfig)

	runTimeout := time.Duration(resolved.TimeoutMs) * time.Millisecond
	if runTimeout <= 0 {
		runTimeout = time.Duration(resolved.TimeoutSeconds) * time.Second
	}
	runCtx, cancel := context.WithTimeout(ctx, runTimeout)
	defer cancel()

	trace := NewTrace(manifest.ID, manifest.TaskFamily, baselineCandidateID, composeRunID, trainingHash)
	trace.RequestFingerprint = RequestFingerprint([]byte(composeRunID + "|" + trainingHash))

	usage := BudgetUsage{
		MaxProposals:   resolved.MaxProposals,
		MaxComposes:    resolved.MaxComposes,
		MaxTokens:      resolved.MaxTokens,
		TimeoutMs:      runTimeout.Milliseconds(),
		TimeoutSeconds: resolved.TimeoutSeconds,
	}
	snapshotBudget := func(phase, reason string) BudgetEvent {
		elapsed := nowFn().Sub(startTime).Milliseconds()
		if elapsed < 0 {
			elapsed = 0
		}
		usage.ElapsedMs = elapsed
		return BudgetEvent{
			ComposeRunID:   composeRunID,
			Phase:          phase,
			ProposalsUsed:  usage.ProposalsUsed,
			MaxProposals:   usage.MaxProposals,
			ComposesUsed:   usage.ComposesUsed,
			MaxComposes:    usage.MaxComposes,
			TokensUsed:     usage.TokensUsed,
			MaxTokens:      usage.MaxTokens,
			ElapsedMs:      usage.ElapsedMs,
			TimeoutSeconds: usage.TimeoutSeconds,
			Exhausted:      usage.Exhausted,
			Reason:         reason,
		}
	}
	recordBudget := func(phase, reason string) {
		be := snapshotBudget(phase, reason)
		trace.AddEvent(TraceEvent{
			Kind:   "budget",
			At:     nowFn(),
			Budget: &be,
		})
	}
	fellBack := false
	recordFallback := func(phase, fromID, toID, trigger, reason string) {
		fellBack = true
		trace.AddEvent(TraceEvent{
			Kind: "fallback",
			At:   nowFn(),
			Fallback: &FallbackEvent{
				ComposeRunID:    composeRunID,
				Phase:           phase,
				FromCandidateID: fromID,
				ToCandidateID:   toID,
				Trigger:         trigger,
				Reason:          reason,
			},
		})
	}
	recordBudget("init", "")

	baselineRunner := g.BaselineRunner
	if baselineRunner == nil {
		baselineRunner = g.Runner
	}
	baselineEval := runTrainingEvaluation(runCtx, manifest.ID, baselineCandidateID, baselineRunner, baselineConfig, trainingFixtures)
	baselineCandidate := buildEvaluatedCandidate("baseline", "baseline", baselineCandidateID, baselineConfig, baselineEval, true, resolved.MetricDimensions, resolved.MetricWeights)

	priorEval := SanitizeTrainingEvaluation(g.PriorEvaluation, holdoutFilter)
	priorTraces := SanitizeTrainingTraces(g.PriorTraces, holdoutFilter)

	evalCache := map[string]EvaluatedCandidate{
		baselineCandidateID: baselineCandidate,
	}
	poolOrder := []string{baselineCandidateID}
	addPoolCandidate := func(cand EvaluatedCandidate) EvaluatedCandidate {
		if existing, ok := evalCache[cand.CandidateID]; ok {
			return existing
		}
		evalCache[cand.CandidateID] = cand
		poolOrder = append(poolOrder, cand.CandidateID)
		return cand
	}

	currentBest := baselineCandidate
	maybeUpdateBest := func(cand EvaluatedCandidate) {
		ranked := RankCandidates([]EvaluatedCandidate{currentBest, cand}, resolved.MetricDimensions, resolved.MetricWeights)
		if len(ranked) > 0 && ranked[0].CandidateID == cand.CandidateID {
			currentBest = cand
		}
	}

	checkBudgetStop := func(phase string) (bool, string) {
		if err := runCtx.Err(); err != nil {
			trigger := "timeout"
			if errors.Is(err, context.Canceled) {
				trigger = "canceled"
			}
			usage.Exhausted = true
			usage.ExhaustReason = trigger
			recordBudget(phase, trigger)
			recordFallback(phase, "", currentBest.CandidateID, trigger, err.Error())
			return true, trigger
		}
		if usage.TokensUsed >= usage.MaxTokens {
			usage.Exhausted = true
			usage.ExhaustReason = "max_tokens"
			recordBudget(phase, "max_tokens")
			recordFallback(phase, "", currentBest.CandidateID, "budget_exhausted", "token budget exhausted")
			return true, "budget_exhausted"
		}
		return false, ""
	}

	var allProposals []ProposalEntry
	var allComposes []ComposeEntry

	// runProposal executes one bounded proposal slot.
	runProposal := func(round, index int, dim string, parent EvaluatedCandidate, evidenceTraces []Trace, prior []ProposalEntry) (ProposalEntry, bool) {
		proposalID := StableProposalID(composeRunID, round, index, dim, parent.CandidateID)
		baseEvalCopy := SanitizeTrainingEvaluation(&parent.Evaluation, holdoutFilter)
		req := ProposeRequest{
			ProposalID:         proposalID,
			ComposeRunID:       composeRunID,
			ManifestID:         manifest.ID,
			ParentManifestID:   manifest.Parent,
			TaskFamily:         manifest.TaskFamily,
			Seed:               manifest.Seed,
			Round:              round,
			Index:              index,
			Dimension:          dim,
			Model:              resolved.Model,
			Strategy:           resolved.Strategy,
			Baseline:           cloneCandidateConfig(baselineConfig),
			CurrentBest:        cloneCandidateConfig(currentBest.Config),
			TrainingFixtures:   cloneFixtures(trainingFixtures),
			TrainingTraces:     SanitizeTrainingTraces(evidenceTraces, holdoutFilter),
			TrainingEvaluation: baseEvalCopy,
			PriorEvaluation:    SanitizeTrainingEvaluation(priorEval, holdoutFilter),
			PriorProposals:     sanitizeProposalEntriesForEvidence(prior, holdoutFilter),
			BudgetRemaining:    remainingBudget(usage, nowFn().Sub(startTime)),
		}
		if err := assertNoGraderVerdictsInPayload(req); err != nil {
			entry := ProposalEntry{
				ProposalID:        proposalID,
				ParentCandidateID: parent.CandidateID,
				Round:             round,
				Index:             index,
				Dimension:         dim,
				Status:            "rejected",
				Fallback:          true,
				Error:             redactText(err.Error()),
			}
			trace.AddEvent(TraceEvent{
				ID:   proposalID,
				Kind: "proposal",
				At:   nowFn(),
				Proposal: &ProposalEvent{
					ProposalID:        proposalID,
					ComposeRunID:      composeRunID,
					ParentCandidateID: parent.CandidateID,
					Dimension:         dim,
					Round:             round,
					Index:             index,
					Model:             resolved.Model,
					Strategy:          resolved.Strategy,
					Status:            "rejected",
					Reason:            err.Error(),
				},
				Error: err.Error(),
			})
			recordFallback("propose", "", currentBest.CandidateID, "grader_verdict_leak", err.Error())
			return entry, false
		}

		resp, propErr := g.Proposer.Propose(runCtx, req)
		usage.ProposalsUsed++
		tokens := max(0, resp.TokensUsed)
		usage.TokensUsed += tokens

		modelUsed := strings.TrimSpace(resp.Model)
		if modelUsed == "" {
			modelUsed = resolved.Model
		}
		entry := ProposalEntry{
			ProposalID:        proposalID,
			ParentCandidateID: parent.CandidateID,
			Round:             round,
			Index:             index,
			Dimension:         dim,
			Rationale:         redactText(resp.Rationale),
			TokensUsed:        tokens,
		}

		if propErr != nil {
			trigger := "proposer_error"
			if errors.Is(propErr, context.DeadlineExceeded) || errors.Is(runCtx.Err(), context.DeadlineExceeded) {
				trigger = "timeout"
				usage.Exhausted = true
				usage.ExhaustReason = "timeout"
			} else if errors.Is(propErr, context.Canceled) || errors.Is(runCtx.Err(), context.Canceled) {
				trigger = "canceled"
				usage.Exhausted = true
				usage.ExhaustReason = "canceled"
			}
			entry.Status = "failed"
			entry.Fallback = true
			entry.Error = redactText(propErr.Error())
			trace.AddEvent(TraceEvent{
				ID:   proposalID,
				Kind: "proposal",
				At:   nowFn(),
				Proposal: &ProposalEvent{
					ProposalID:        proposalID,
					ComposeRunID:      composeRunID,
					ParentCandidateID: parent.CandidateID,
					Dimension:         dim,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          resolved.Strategy,
					Status:            "failed",
					Rationale:         resp.Rationale,
					Reason:            propErr.Error(),
					TokensUsed:        tokens,
				},
				Error: propErr.Error(),
			})
			recordFallback("propose", "", currentBest.CandidateID, trigger, propErr.Error())
			return entry, usage.Exhausted || usage.TokensUsed >= usage.MaxTokens
		}

		if usage.TokensUsed > usage.MaxTokens {
			usage.Exhausted = true
			usage.ExhaustReason = "token_budget_exceeded"
			entry.Status = "rejected"
			entry.Fallback = true
			entry.Error = "token budget exceeded"
			trace.AddEvent(TraceEvent{
				ID:   proposalID,
				Kind: "proposal",
				At:   nowFn(),
				Proposal: &ProposalEvent{
					ProposalID:        proposalID,
					ComposeRunID:      composeRunID,
					ParentCandidateID: parent.CandidateID,
					Dimension:         dim,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          resolved.Strategy,
					Status:            "rejected",
					Rationale:         resp.Rationale,
					Reason:            "token budget exceeded",
					TokensUsed:        tokens,
				},
				Error: "token budget exceeded",
			})
			recordBudget("propose", "token_budget_exceeded")
			recordFallback("propose", "", currentBest.CandidateID, "budget_exhausted", "proposal exceeded token budget")
			return entry, true
		}

		if resp.KeepBase {
			entry.Status = "kept_base"
			entry.KeepBase = true
			entry.CandidateID = parent.CandidateID
			entry.Candidate = cloneCandidateConfig(parent.Config)
			copied := parent
			entry.Evaluated = &copied
			trace.AddEvent(TraceEvent{
				ID:   proposalID,
				Kind: "proposal",
				At:   nowFn(),
				Proposal: &ProposalEvent{
					ProposalID:        proposalID,
					ComposeRunID:      composeRunID,
					CandidateID:       parent.CandidateID,
					ParentCandidateID: parent.CandidateID,
					Dimension:         dim,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          parent.Config.Strategy,
					PromptVersion:     parent.Config.PromptVersion,
					Parameters:        parent.Config.Parameters,
					Status:            "kept_base",
					Rationale:         resp.Rationale,
					TokensUsed:        tokens,
				},
			})
			return entry, false
		}

		if isEmptyCandidate(resp.Candidate) {
			entry.Status = "rejected"
			entry.Fallback = true
			entry.Error = "empty proposal reply"
			trace.AddEvent(TraceEvent{
				ID:   proposalID,
				Kind: "proposal",
				At:   nowFn(),
				Proposal: &ProposalEvent{
					ProposalID:        proposalID,
					ComposeRunID:      composeRunID,
					ParentCandidateID: parent.CandidateID,
					Dimension:         dim,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          resolved.Strategy,
					Status:            "rejected",
					Rationale:         resp.Rationale,
					Reason:            "empty proposal reply",
					TokensUsed:        tokens,
				},
				Error: "empty proposal reply",
			})
			recordFallback("propose", "", currentBest.CandidateID, "empty_reply", "empty proposal reply")
			return entry, false
		}

		candCfg := cloneCandidateConfig(resp.Candidate)
		if strings.TrimSpace(candCfg.Model) == "" {
			candCfg.Model = modelUsed
		}
		if err := validateProposedCandidate(candCfg, holdoutFilter); err != nil {
			trigger := "invalid_proposal"
			switch {
			case errors.Is(err, ErrGraderVerdictLeak):
				trigger = "grader_verdict_leak"
			case errors.Is(err, ErrHoldoutLeak):
				trigger = "holdout_leak"
			}
			entry.Status = "rejected"
			entry.Fallback = true
			entry.Error = redactText(err.Error())
			trace.AddEvent(TraceEvent{
				ID:   proposalID,
				Kind: "proposal",
				At:   nowFn(),
				Proposal: &ProposalEvent{
					ProposalID:        proposalID,
					ComposeRunID:      composeRunID,
					ParentCandidateID: parent.CandidateID,
					Dimension:         dim,
					Round:             round,
					Index:             index,
					Model:             candCfg.Model,
					Strategy:          candCfg.Strategy,
					PromptVersion:     candCfg.PromptVersion,
					Status:            "rejected",
					Rationale:         resp.Rationale,
					Reason:            err.Error(),
					TokensUsed:        tokens,
				},
				Error: err.Error(),
			})
			recordFallback("propose", "", currentBest.CandidateID, trigger, err.Error())
			return entry, false
		}

		candID := StableCandidateID(manifest.ID, candCfg)
		var evaluated EvaluatedCandidate
		if cached, ok := evalCache[candID]; ok {
			evaluated = cached
		} else {
			eval := runTrainingEvaluation(runCtx, manifest.ID, candID, g.Runner, candCfg, trainingFixtures)
			if runCtx.Err() != nil {
				trigger := "timeout"
				if errors.Is(runCtx.Err(), context.Canceled) {
					trigger = "canceled"
				}
				usage.Exhausted = true
				usage.ExhaustReason = trigger
				entry.Status = "failed"
				entry.Fallback = true
				entry.Error = redactText(runCtx.Err().Error())
				trace.AddEvent(TraceEvent{
					ID:   proposalID,
					Kind: "proposal",
					At:   nowFn(),
					Proposal: &ProposalEvent{
						ProposalID:        proposalID,
						ComposeRunID:      composeRunID,
						CandidateID:       candID,
						ParentCandidateID: parent.CandidateID,
						Dimension:         dim,
						Round:             round,
						Index:             index,
						Model:             candCfg.Model,
						Strategy:          candCfg.Strategy,
						PromptVersion:     candCfg.PromptVersion,
						Status:            "failed",
						Rationale:         resp.Rationale,
						Reason:            runCtx.Err().Error(),
						TokensUsed:        tokens,
					},
					Error: runCtx.Err().Error(),
				})
				recordBudget("propose", trigger)
				recordFallback("propose", candID, currentBest.CandidateID, trigger, runCtx.Err().Error())
				return entry, true
			}
			label := fmt.Sprintf("proposal-r%d-%d-%s", round, index, dim)
			evaluated = addPoolCandidate(buildEvaluatedCandidate(label, "proposal", candID, candCfg, eval, false, resolved.MetricDimensions, resolved.MetricWeights))
		}
		maybeUpdateBest(evaluated)

		entry.Status = "accepted"
		entry.CandidateID = candID
		entry.Candidate = candCfg
		copied := evaluated
		entry.Evaluated = &copied
		trace.AddEvent(TraceEvent{
			ID:   proposalID,
			Kind: "proposal",
			At:   nowFn(),
			Proposal: &ProposalEvent{
				ProposalID:        proposalID,
				ComposeRunID:      composeRunID,
				CandidateID:       candID,
				ParentCandidateID: parent.CandidateID,
				Dimension:         dim,
				Round:             round,
				Index:             index,
				Model:             candCfg.Model,
				Strategy:          candCfg.Strategy,
				PromptVersion:     candCfg.PromptVersion,
				Parameters:        candCfg.Parameters,
				Status:            "accepted",
				Rationale:         resp.Rationale,
				TokensUsed:        tokens,
			},
			Metrics: evaluated.Metrics.Values,
		})
		return entry, false
	}

	// runCompose executes one bounded compose slot over valid proposals.
	runCompose := func(round, index int, validProposals []ProposalEntry) (ComposeEntry, bool) {
		sourceIDs := make([]string, 0, len(validProposals))
		for _, p := range validProposals {
			sourceIDs = append(sourceIDs, p.ProposalID)
		}
		composeID := StableComposeID(composeRunID, round, index, sourceIDs)
		req := ComposeRequest{
			ComposeID:        composeID,
			ComposeRunID:     composeRunID,
			ManifestID:       manifest.ID,
			TaskFamily:       manifest.TaskFamily,
			Seed:             manifest.Seed,
			Round:            round,
			Index:            index,
			Model:            resolved.Model,
			Strategy:         resolved.Strategy,
			Baseline:         sanitizeEvaluatedCandidateForEvidence(baselineCandidate, holdoutFilter),
			CurrentBest:      sanitizeEvaluatedCandidateForEvidence(currentBest, holdoutFilter),
			Proposals:        sanitizeProposalEntriesForEvidence(validProposals, holdoutFilter),
			TrainingFixtures: cloneFixtures(trainingFixtures),
			Dimensions:       append([]string(nil), resolved.MetricDimensions...),
			Weights:          normalizeWeights(resolved.MetricWeights),
			BudgetRemaining:  remainingBudget(usage, nowFn().Sub(startTime)),
		}
		if err := assertNoGraderVerdictsInPayload(req); err != nil {
			entry := ComposeEntry{
				ComposeID:         composeID,
				SourceProposalIDs: append([]string(nil), sourceIDs...),
				Round:             round,
				Index:             index,
				Status:            "rejected",
				Fallback:          true,
				Error:             redactText(err.Error()),
			}
			trace.AddEvent(TraceEvent{
				ID:   composeID,
				Kind: "compose",
				At:   nowFn(),
				Compose: &ComposeEvent{
					ComposeID:         composeID,
					ComposeRunID:      composeRunID,
					SourceProposalIDs: sourceIDs,
					Round:             round,
					Index:             index,
					Model:             resolved.Model,
					Strategy:          resolved.Strategy,
					Status:            "rejected",
					Reason:            err.Error(),
				},
				Error: err.Error(),
			})
			recordFallback("compose", "", currentBest.CandidateID, "grader_verdict_leak", err.Error())
			return entry, false
		}

		resp, compErr := g.Composer.Compose(runCtx, req)
		usage.ComposesUsed++
		tokens := max(0, resp.TokensUsed)
		usage.TokensUsed += tokens

		modelUsed := strings.TrimSpace(resp.Model)
		if modelUsed == "" {
			modelUsed = resolved.Model
		}
		usedSources := resp.SourceProposalIDs
		if len(usedSources) == 0 {
			usedSources = sourceIDs
		}
		entry := ComposeEntry{
			ComposeID:         composeID,
			SourceProposalIDs: append([]string(nil), usedSources...),
			Round:             round,
			Index:             index,
			Rationale:         redactText(resp.Rationale),
			TokensUsed:        tokens,
		}

		if compErr != nil {
			trigger := "composer_error"
			if errors.Is(compErr, context.DeadlineExceeded) || errors.Is(runCtx.Err(), context.DeadlineExceeded) {
				trigger = "timeout"
				usage.Exhausted = true
				usage.ExhaustReason = "timeout"
			} else if errors.Is(compErr, context.Canceled) || errors.Is(runCtx.Err(), context.Canceled) {
				trigger = "canceled"
				usage.Exhausted = true
				usage.ExhaustReason = "canceled"
			}
			entry.Status = "failed"
			entry.Fallback = true
			entry.Error = redactText(compErr.Error())
			trace.AddEvent(TraceEvent{
				ID:   composeID,
				Kind: "compose",
				At:   nowFn(),
				Compose: &ComposeEvent{
					ComposeID:         composeID,
					ComposeRunID:      composeRunID,
					SourceProposalIDs: usedSources,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          resolved.Strategy,
					Status:            "failed",
					Rationale:         resp.Rationale,
					Reason:            compErr.Error(),
					TokensUsed:        tokens,
				},
				Error: compErr.Error(),
			})
			recordFallback("compose", "", currentBest.CandidateID, trigger, compErr.Error())
			return entry, usage.Exhausted || usage.TokensUsed >= usage.MaxTokens
		}

		if usage.TokensUsed > usage.MaxTokens {
			usage.Exhausted = true
			usage.ExhaustReason = "token_budget_exceeded"
			entry.Status = "rejected"
			entry.Fallback = true
			entry.Error = "token budget exceeded"
			trace.AddEvent(TraceEvent{
				ID:   composeID,
				Kind: "compose",
				At:   nowFn(),
				Compose: &ComposeEvent{
					ComposeID:         composeID,
					ComposeRunID:      composeRunID,
					SourceProposalIDs: usedSources,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          resolved.Strategy,
					Status:            "rejected",
					Rationale:         resp.Rationale,
					Reason:            "token budget exceeded",
					TokensUsed:        tokens,
				},
				Error: "token budget exceeded",
			})
			recordBudget("compose", "token_budget_exceeded")
			recordFallback("compose", "", currentBest.CandidateID, "budget_exhausted", "compose exceeded token budget")
			return entry, true
		}

		if resp.KeepBase {
			entry.Status = "kept_base"
			entry.KeepBase = true
			entry.CandidateID = currentBest.CandidateID
			entry.Candidate = cloneCandidateConfig(currentBest.Config)
			copied := currentBest
			entry.Evaluated = &copied
			trace.AddEvent(TraceEvent{
				ID:   composeID,
				Kind: "compose",
				At:   nowFn(),
				Compose: &ComposeEvent{
					ComposeID:         composeID,
					ComposeRunID:      composeRunID,
					CandidateID:       currentBest.CandidateID,
					SourceProposalIDs: usedSources,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          currentBest.Config.Strategy,
					PromptVersion:     currentBest.Config.PromptVersion,
					Parameters:        currentBest.Config.Parameters,
					Status:            "kept_base",
					Rationale:         resp.Rationale,
					TokensUsed:        tokens,
				},
			})
			return entry, false
		}

		if isEmptyCandidate(resp.Candidate) {
			entry.Status = "rejected"
			entry.Fallback = true
			entry.Error = "empty compose reply"
			trace.AddEvent(TraceEvent{
				ID:   composeID,
				Kind: "compose",
				At:   nowFn(),
				Compose: &ComposeEvent{
					ComposeID:         composeID,
					ComposeRunID:      composeRunID,
					SourceProposalIDs: usedSources,
					Round:             round,
					Index:             index,
					Model:             modelUsed,
					Strategy:          resolved.Strategy,
					Status:            "rejected",
					Rationale:         resp.Rationale,
					Reason:            "empty compose reply",
					TokensUsed:        tokens,
				},
				Error: "empty compose reply",
			})
			recordFallback("compose", "", currentBest.CandidateID, "empty_reply", "empty compose reply")
			return entry, false
		}

		candCfg := cloneCandidateConfig(resp.Candidate)
		if strings.TrimSpace(candCfg.Model) == "" {
			candCfg.Model = modelUsed
		}
		if err := validateProposedCandidate(candCfg, holdoutFilter); err != nil {
			trigger := "invalid_compose"
			switch {
			case errors.Is(err, ErrGraderVerdictLeak):
				trigger = "grader_verdict_leak"
			case errors.Is(err, ErrHoldoutLeak):
				trigger = "holdout_leak"
			}
			entry.Status = "rejected"
			entry.Fallback = true
			entry.Error = redactText(err.Error())
			trace.AddEvent(TraceEvent{
				ID:   composeID,
				Kind: "compose",
				At:   nowFn(),
				Compose: &ComposeEvent{
					ComposeID:         composeID,
					ComposeRunID:      composeRunID,
					SourceProposalIDs: usedSources,
					Round:             round,
					Index:             index,
					Model:             candCfg.Model,
					Strategy:          candCfg.Strategy,
					PromptVersion:     candCfg.PromptVersion,
					Status:            "rejected",
					Rationale:         resp.Rationale,
					Reason:            err.Error(),
					TokensUsed:        tokens,
				},
				Error: err.Error(),
			})
			recordFallback("compose", "", currentBest.CandidateID, trigger, err.Error())
			return entry, false
		}

		candID := StableCandidateID(manifest.ID, candCfg)
		var evaluated EvaluatedCandidate
		if cached, ok := evalCache[candID]; ok {
			evaluated = cached
		} else {
			eval := runTrainingEvaluation(runCtx, manifest.ID, candID, g.Runner, candCfg, trainingFixtures)
			if runCtx.Err() != nil {
				trigger := "timeout"
				if errors.Is(runCtx.Err(), context.Canceled) {
					trigger = "canceled"
				}
				usage.Exhausted = true
				usage.ExhaustReason = trigger
				entry.Status = "failed"
				entry.Fallback = true
				entry.Error = redactText(runCtx.Err().Error())
				trace.AddEvent(TraceEvent{
					ID:   composeID,
					Kind: "compose",
					At:   nowFn(),
					Compose: &ComposeEvent{
						ComposeID:         composeID,
						ComposeRunID:      composeRunID,
						CandidateID:       candID,
						SourceProposalIDs: usedSources,
						Round:             round,
						Index:             index,
						Model:             candCfg.Model,
						Strategy:          candCfg.Strategy,
						PromptVersion:     candCfg.PromptVersion,
						Status:            "failed",
						Rationale:         resp.Rationale,
						Reason:            runCtx.Err().Error(),
						TokensUsed:        tokens,
					},
					Error: runCtx.Err().Error(),
				})
				recordBudget("compose", trigger)
				recordFallback("compose", candID, currentBest.CandidateID, trigger, runCtx.Err().Error())
				return entry, true
			}
			label := fmt.Sprintf("compose-r%d-%d", round, index)
			evaluated = addPoolCandidate(buildEvaluatedCandidate(label, "compose", candID, candCfg, eval, false, resolved.MetricDimensions, resolved.MetricWeights))
		}
		maybeUpdateBest(evaluated)

		entry.Status = "accepted"
		entry.CandidateID = candID
		entry.Candidate = candCfg
		copied := evaluated
		entry.Evaluated = &copied
		trace.AddEvent(TraceEvent{
			ID:   composeID,
			Kind: "compose",
			At:   nowFn(),
			Compose: &ComposeEvent{
				ComposeID:         composeID,
				ComposeRunID:      composeRunID,
				CandidateID:       candID,
				SourceProposalIDs: usedSources,
				Round:             round,
				Index:             index,
				Model:             candCfg.Model,
				Strategy:          candCfg.Strategy,
				PromptVersion:     candCfg.PromptVersion,
				Parameters:        candCfg.Parameters,
				Status:            "accepted",
				Rationale:         resp.Rationale,
				TokensUsed:        tokens,
			},
			Metrics: evaluated.Metrics.Values,
		})
		return entry, false
	}

	collectTrainingTraces := func(evals ...Evaluation) []Trace {
		out := make([]Trace, 0, len(priorTraces)+len(trainingFixtures)*len(evals))
		for _, ev := range evals {
			for _, cr := range ev.Cases {
				if !cr.Holdout {
					out = append(out, cr.Trace)
				}
			}
		}
		out = append(out, priorTraces...)
		return out
	}

	if resolved.Mode == "parallel" {
		validProposals := make([]ProposalEntry, 0, resolved.MaxProposals)
		evidenceTraces := collectTrainingTraces(baselineCandidate.Evaluation)
		for i := 0; i < resolved.MaxProposals; i++ {
			if stopped, _ := checkBudgetStop("propose"); stopped {
				break
			}
			dim := resolved.Dimensions[i%len(resolved.Dimensions)]
			entry, stop := runProposal(1, i+1, dim, baselineCandidate, evidenceTraces, nil)
			allProposals = append(allProposals, entry)
			if entry.Status == "accepted" && entry.Evaluated != nil {
				validProposals = append(validProposals, entry)
			}
			if stop {
				break
			}
		}
		recordBudget("propose", usage.ExhaustReason)

		if len(validProposals) == 0 {
			recordFallback("compose", "", currentBest.CandidateID, "no_valid_proposals", "no valid proposals available for compose; retaining current best")
		} else {
			for c := 0; c < resolved.MaxComposes; c++ {
				if stopped, _ := checkBudgetStop("compose"); stopped {
					break
				}
				entry, stop := runCompose(1, c+1, validProposals)
				allComposes = append(allComposes, entry)
				if stop {
					break
				}
			}
		}
		recordBudget("compose", usage.ExhaustReason)
	} else {
		// Sequential mode (Harness² depth): rounds of bounded propose -> compose.
		validHistory := make([]ProposalEntry, 0, resolved.MaxProposals)
		for round := 1; round <= resolved.MaxComposes; round++ {
			if usage.ProposalsUsed >= usage.MaxProposals {
				break
			}
			if stopped, _ := checkBudgetStop("propose"); stopped {
				break
			}
			roundParent := currentBest
			evidenceTraces := collectTrainingTraces(baselineCandidate.Evaluation, roundParent.Evaluation)
			roundValid := make([]ProposalEntry, 0, len(resolved.Dimensions))
			budgetStopped := false
			for dIdx, dim := range resolved.Dimensions {
				if usage.ProposalsUsed >= usage.MaxProposals {
					break
				}
				if stopped, _ := checkBudgetStop("propose"); stopped {
					budgetStopped = true
					break
				}
				entry, stop := runProposal(round, dIdx+1, dim, roundParent, evidenceTraces, allProposals)
				allProposals = append(allProposals, entry)
				if entry.Status == "accepted" && entry.Evaluated != nil {
					roundValid = append(roundValid, entry)
					validHistory = append(validHistory, entry)
				}
				if stop {
					budgetStopped = true
					break
				}
			}
			recordBudget("propose", usage.ExhaustReason)
			if budgetStopped {
				break
			}
			if len(validHistory) == 0 {
				recordFallback("compose", "", currentBest.CandidateID, "no_valid_proposals", "no valid proposals available for sequential compose; retaining current best")
				continue
			}
			if usage.ComposesUsed >= usage.MaxComposes {
				break
			}
			if stopped, _ := checkBudgetStop("compose"); stopped {
				break
			}
			compEntry, stop := runCompose(round, 1, validHistory)
			allComposes = append(allComposes, compEntry)
			recordBudget("compose", usage.ExhaustReason)
			if stop {
				break
			}
			_ = roundValid
		}
	}

	// Build final candidate pool in deterministic creation order.
	pool := make([]EvaluatedCandidate, 0, len(poolOrder))
	poolByID := make(map[string]EvaluatedCandidate, len(poolOrder))
	for _, id := range poolOrder {
		cand := evalCache[id]
		pool = append(pool, cand)
		poolByID[id] = cand
	}

	// Recompute consistent multi-dimensional summaries across the final pool.
	deterministicRanks := RankCandidates(pool, resolved.MetricDimensions, resolved.MetricWeights)
	rankByID := make(map[string]CandidateRank, len(deterministicRanks))
	for _, r := range deterministicRanks {
		rankByID[r.CandidateID] = r
	}
	for i := range pool {
		r := rankByID[pool[i].CandidateID]
		pool[i].Metrics.CompositeScore = r.CompositeScore
		pool[i].Metrics.PresentCount = r.PresentCount
		pool[i].Metrics.Missing = append([]string(nil), r.Missing...)
		pool[i].Metrics.ActiveDimensions = activeDimsFromRank(r)
		poolByID[pool[i].CandidateID] = pool[i]
	}
	baselineCandidate = poolByID[baselineCandidateID]

	selector := g.Selector
	isDefaultSelector := false
	if selector == nil {
		selector = DeterministicSelector{}
		isDefaultSelector = true
	}

	selectReq := SelectRequest{
		ComposeRunID:    composeRunID,
		ManifestID:      manifest.ID,
		TaskFamily:      manifest.TaskFamily,
		Seed:            manifest.Seed,
		Model:           resolved.Model,
		Strategy:        resolved.Strategy,
		Baseline:        sanitizeEvaluatedCandidateForEvidence(baselineCandidate, holdoutFilter),
		Candidates:      sanitizeEvaluatedCandidatesForEvidence(pool, holdoutFilter),
		Dimensions:      append([]string(nil), resolved.MetricDimensions...),
		Weights:         normalizeWeights(resolved.MetricWeights),
		BudgetRemaining: remainingBudget(usage, nowFn().Sub(startTime)),
	}
	canonicalDecision, _ := (DeterministicSelector{}).Select(context.Background(), SelectRequest{
		ComposeRunID: composeRunID,
		ManifestID:   manifest.ID,
		TaskFamily:   manifest.TaskFamily,
		Seed:         manifest.Seed,
		Model:        resolved.Model,
		Strategy:     resolved.Strategy,
		Baseline:     baselineCandidate,
		Candidates:   pool,
		Dimensions:   append([]string(nil), resolved.MetricDimensions...),
		Weights:      normalizeWeights(resolved.MetricWeights),
	})

	var decision SelectDecision
	var selectErr error
	if !isDefaultSelector && (runCtx.Err() != nil || usage.TokensUsed >= usage.MaxTokens) {
		reason := "budget exhausted before selector"
		trigger := "budget_exhausted"
		if runCtx.Err() != nil {
			reason = runCtx.Err().Error()
			trigger = "timeout"
			if errors.Is(runCtx.Err(), context.Canceled) {
				trigger = "canceled"
			}
		}
		decision = canonicalDecision
		decision.Fallback = true
		decision.FallbackReason = reason
		recordFallback("select", "", decision.SelectedCandidateID, trigger, reason)
	} else {
		decision, selectErr = selector.Select(runCtx, selectReq)
		selTokens := max(0, decision.TokensUsed)
		usage.TokensUsed += selTokens
		decision.TokensUsed = selTokens

		fallbackReason := ""
		fallbackTrigger := ""
		switch {
		case selectErr != nil:
			fallbackReason = selectErr.Error()
			fallbackTrigger = "selector_error"
			if errors.Is(selectErr, context.DeadlineExceeded) || errors.Is(runCtx.Err(), context.DeadlineExceeded) {
				fallbackTrigger = "timeout"
				usage.Exhausted = true
				usage.ExhaustReason = "timeout"
			}
		case usage.TokensUsed > usage.MaxTokens:
			usage.Exhausted = true
			usage.ExhaustReason = "token_budget_exceeded"
			fallbackReason = "selector exceeded token budget"
			fallbackTrigger = "budget_exhausted"
		case strings.TrimSpace(decision.SelectedCandidateID) == "":
			fallbackReason = "selector returned empty candidateId"
			fallbackTrigger = "empty_reply"
		default:
			if _, ok := poolByID[decision.SelectedCandidateID]; !ok {
				fallbackReason = fmt.Sprintf("selector chose unknown candidateId %q", decision.SelectedCandidateID)
				fallbackTrigger = "invalid_selection"
			}
		}
		if fallbackReason != "" {
			fallbackDecision := canonicalDecision
			fallbackDecision.Fallback = true
			fallbackDecision.FallbackReason = fallbackReason
			fallbackDecision.TokensUsed = selTokens
			decision = fallbackDecision
			recordFallback("select", "", decision.SelectedCandidateID, fallbackTrigger, fallbackReason)
		}
	}

	// Never trust caller-supplied Ranking or SelectedLabel: always use the
	// locally computed canonical DeterministicSelector ranking and pool label,
	// while preserving selector rationale, tokens, and fallback metadata.
	selected := poolByID[decision.SelectedCandidateID]
	decision.SelectedCandidateID = selected.CandidateID
	decision.SelectedLabel = selected.Label
	decision.Ranking = cloneCandidateRanks(canonicalDecision.Ranking)
	decision.Rationale = redactText(decision.Rationale)
	decision.FallbackReason = redactText(decision.FallbackReason)

	candIDs := make([]string, 0, len(decision.Ranking))
	scoreMap := make(map[string]float64, len(decision.Ranking))
	for _, r := range decision.Ranking {
		candIDs = append(candIDs, r.CandidateID)
		scoreMap[r.CandidateID] = r.CompositeScore
	}
	trace.AddEvent(TraceEvent{
		Kind: "selection",
		At:   nowFn(),
		Selection: &SelectionEvent{
			ComposeRunID:        composeRunID,
			SelectedCandidateID: selected.CandidateID,
			SelectedLabel:       selected.Label,
			BaselineCandidateID: baselineCandidateID,
			Rationale:           decision.Rationale,
			CandidateIDs:        candIDs,
			Scores:              scoreMap,
			Fallback:            decision.Fallback,
			FallbackReason:      decision.FallbackReason,
			TokensUsed:          decision.TokensUsed,
		},
		Metrics: selected.Metrics.Values,
	})
	recordBudget("final", usage.ExhaustReason)

	trace.CandidateID = selected.CandidateID
	trace.Metrics = selected.Metrics.TraceMetrics
	finalPayload, _ := json.Marshal(struct {
		ComposeRunID        string          `json:"composeRunId"`
		SelectedCandidateID string          `json:"selectedCandidateId"`
		SelectedLabel       string          `json:"selectedLabel"`
		FellBack            bool            `json:"fellBack"`
		Candidate           CandidateConfig `json:"candidate"`
		Rationale           string          `json:"rationale,omitempty"`
	}{
		ComposeRunID:        composeRunID,
		SelectedCandidateID: selected.CandidateID,
		SelectedLabel:       selected.Label,
		FellBack:            fellBack || decision.Fallback,
		Candidate:           selected.Config,
		Rationale:           decision.Rationale,
	})
	trace.SetFinalOutput(string(finalPayload))
	if err := trace.Validate(); err != nil {
		return GenerateResult{}, fmt.Errorf("generator: invalid compose trace: %w", err)
	}

	// Postcondition: neither training nor holdout fixtures were mutated.
	if fixtureSliceDigest(set.Fixtures) != trainingBefore || fixtureSliceDigest(set.Holdout) != holdoutBefore {
		return GenerateResult{}, errors.New("generator: fixed fixture set was mutated during generation")
	}

	return GenerateResult{
		ManifestID:   manifest.ID,
		ComposeRunID: composeRunID,
		Config:       resolved,
		Baseline:     baselineCandidate,
		Selected:     selected,
		Proposals:    allProposals,
		Composes:     allComposes,
		Selection:    decision,
		Budget:       usage,
		FellBack:     fellBack || decision.Fallback,
		Trace:        trace,
	}, nil
}

// EvaluateSelectedAB evaluates the candidate selected by Generate against
// baseline over training and copied holdout fixtures using the existing P0/P1
// EvaluateAB runner. Holdout evaluation happens strictly after selection.
func EvaluateSelectedAB(ctx context.Context, manifest Manifest, set FixtureSet, baseline, candidate CandidateRunner, generated GenerateResult) (ABResult, error) {
	if err := ValidateCandidateConfig(generated.Selected.Config); err != nil {
		return ABResult{}, fmt.Errorf("evaluate selected: %w", err)
	}
	evalManifest := manifest
	evalManifest.Candidate = cloneCandidateConfig(generated.Selected.Config)
	evalManifest.HashSHA256 = ""
	return EvaluateAB(ctx, evalManifest, set, baseline, candidate)
}

// DeterministicSelector selects the highest-ranked candidate using trace
// metrics across Voice, Emotion, Empathy, CharacterConsistency, Evidence, and
// CitationSafety, handling missing dimensions and deterministic tie-breaking.
type DeterministicSelector struct{}

func (DeterministicSelector) Select(_ context.Context, req SelectRequest) (SelectDecision, error) {
	if len(req.Candidates) == 0 {
		return SelectDecision{}, errors.New("selector: candidate pool is empty")
	}
	ranks := RankCandidates(req.Candidates, req.Dimensions, req.Weights)
	winner := ranks[0]
	var rationale strings.Builder
	fmt.Fprintf(&rationale, "selected %s (%s, origin=%s): completion=%.3f errors=%d composite=%.4f presentDims=%d",
		winner.CandidateID, winner.Label, winner.Origin, winner.CompletionRate, winner.Errors, winner.CompositeScore, winner.PresentCount)
	if len(winner.Values) > 0 {
		dims := make([]string, 0, len(winner.Values))
		for k := range winner.Values {
			dims = append(dims, k)
		}
		slices.Sort(dims)
		parts := make([]string, 0, len(dims))
		for _, d := range dims {
			parts = append(parts, fmt.Sprintf("%s=%.4f", d, winner.Values[d]))
		}
		rationale.WriteString(" metrics=[")
		rationale.WriteString(strings.Join(parts, ", "))
		rationale.WriteString("]")
	}
	if len(winner.Missing) > 0 {
		rationale.WriteString(" missing=[")
		rationale.WriteString(strings.Join(winner.Missing, ", "))
		rationale.WriteString("]")
	}
	if len(ranks) > 1 {
		runnerUp := ranks[1]
		fmt.Fprintf(&rationale, "; runnerUp=%s composite=%.4f errors=%d", runnerUp.CandidateID, runnerUp.CompositeScore, runnerUp.Errors)
	}
	return SelectDecision{
		SelectedCandidateID: winner.CandidateID,
		SelectedLabel:       winner.Label,
		Rationale:           rationale.String(),
		Ranking:             ranks,
	}, nil
}

// MetricComposer is an offline, vendor-agnostic Composer implementation that
// synthesizes per-dimension leaders across role-dialogue (Voice, Emotion,
// Empathy, CharacterConsistency) and story-QA (Evidence, CitationSafety) trace
// metrics.
type MetricComposer struct {
	TokensPerCall int
}

func (c MetricComposer) Compose(_ context.Context, req ComposeRequest) (ComposeResponse, error) {
	if len(req.Proposals) == 0 {
		return ComposeResponse{
			Candidate:  cloneCandidateConfig(req.CurrentBest.Config),
			KeepBase:   true,
			Rationale:  "no valid proposals to compose; keeping current best",
			TokensUsed: max(0, c.TokensPerCall),
			Model:      req.Model,
		}, nil
	}

	candidates := make([]EvaluatedCandidate, 0, len(req.Proposals)+1)
	candidates = append(candidates, req.CurrentBest)
	proposalByCandidateID := make(map[string]ProposalEntry, len(req.Proposals))
	for _, p := range req.Proposals {
		if p.Evaluated == nil {
			continue
		}
		candidates = append(candidates, *p.Evaluated)
		if _, exists := proposalByCandidateID[p.CandidateID]; !exists {
			proposalByCandidateID[p.CandidateID] = p
		}
	}
	if len(candidates) == 1 {
		return ComposeResponse{
			Candidate:  cloneCandidateConfig(req.CurrentBest.Config),
			KeepBase:   true,
			Rationale:  "no evaluated proposals to compose; keeping current best",
			TokensUsed: max(0, c.TokensPerCall),
			Model:      req.Model,
		}, nil
	}

	ranks := RankCandidates(candidates, req.Dimensions, req.Weights)
	rankIndex := make(map[string]int, len(ranks))
	rankByID := make(map[string]CandidateRank, len(ranks))
	for i, r := range ranks {
		rankIndex[r.CandidateID] = i
		rankByID[r.CandidateID] = r
	}
	baseRank := rankByID[req.CurrentBest.CandidateID]

	// Determine per-dimension proposal leaders that strictly improve on
	// currentBest (or fill a dimension missing on currentBest).
	priority := priorityOrderFor(req.Dimensions)
	dimLeaders := make(map[string]ProposalEntry)
	for _, dim := range priority {
		baseVal, baseHas := baseRank.Values[dim]
		var bestProp ProposalEntry
		bestVal := baseVal
		hasLeader := false
		for _, p := range req.Proposals {
			if p.Evaluated == nil {
				continue
			}
			pr := rankByID[p.CandidateID]
			if pr.Errors > baseRank.Errors {
				continue
			}
			val, ok := pr.Values[dim]
			if !ok {
				continue
			}
			improves := (!baseHas) || (scoreUnits(val) > scoreUnits(baseVal))
			if !improves {
				continue
			}
			if !hasLeader ||
				scoreUnits(val) > scoreUnits(bestVal) ||
				(scoreUnits(val) == scoreUnits(bestVal) && rankIndex[p.CandidateID] < rankIndex[bestProp.CandidateID]) ||
				(scoreUnits(val) == scoreUnits(bestVal) && rankIndex[p.CandidateID] == rankIndex[bestProp.CandidateID] && p.ProposalID < bestProp.ProposalID) {
				bestProp = p
				bestVal = val
				hasLeader = true
			}
		}
		if hasLeader {
			dimLeaders[dim] = bestProp
		}
	}

	// Pick overall best proposal if it beats currentBest even without metric
	// improvements (e.g., error reduction).
	var topProposal *ProposalEntry
	for _, r := range ranks {
		if r.CandidateID == req.CurrentBest.CandidateID {
			break
		}
		if p, ok := proposalByCandidateID[r.CandidateID]; ok {
			copied := p
			topProposal = &copied
			break
		}
	}

	if len(dimLeaders) == 0 && topProposal == nil {
		return ComposeResponse{
			Candidate:  cloneCandidateConfig(req.CurrentBest.Config),
			KeepBase:   true,
			Rationale:  "no proposal improved completion or any observed trace metric over current best; keeping current best",
			TokensUsed: max(0, c.TokensPerCall),
			Model:      req.Model,
		}, nil
	}

	// Start from the overall strongest proposal (or currentBest if combining
	// complementary specialists) and merge parameters in deterministic priority order.
	var anchor CandidateConfig
	if topProposal != nil {
		anchor = cloneCandidateConfig(topProposal.Candidate)
	} else {
		anchor = cloneCandidateConfig(req.CurrentBest.Config)
	}
	mergedParams := make(map[string]string)
	for k, v := range anchor.Parameters {
		mergedParams[k] = v
	}

	sourceSet := make(map[string]bool)
	notes := make([]string, 0, len(dimLeaders)+1)
	if topProposal != nil {
		sourceSet[topProposal.ProposalID] = true
		notes = append(notes, fmt.Sprintf("anchor=%s(%s)", topProposal.ProposalID, topProposal.Dimension))
	}

	// Apply lower-priority dimension leaders first so higher-priority dimensions
	// win on parameter key conflicts deterministically.
	for i := len(priority) - 1; i >= 0; i-- {
		dim := priority[i]
		leader, ok := dimLeaders[dim]
		if !ok {
			continue
		}
		sourceSet[leader.ProposalID] = true
		if topProposal == nil && strings.TrimSpace(leader.Candidate.PromptVersion) != "" {
			anchor.PromptVersion = leader.Candidate.PromptVersion
		}
		keys := make([]string, 0, len(leader.Candidate.Parameters))
		for k := range leader.Candidate.Parameters {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			mergedParams[k] = leader.Candidate.Parameters[k]
		}
	}
	for _, dim := range priority {
		if leader, ok := dimLeaders[dim]; ok {
			notes = append(notes, fmt.Sprintf("%s<-%s(%.4f)", dim, leader.ProposalID, rankByID[leader.CandidateID].Values[dim]))
		}
	}

	sources := make([]string, 0, len(sourceSet))
	for id := range sourceSet {
		sources = append(sources, id)
	}
	slices.Sort(sources)

	composed := CandidateConfig{
		PromptVersion: anchor.PromptVersion,
		Strategy:      composedStrategyName(anchor.Strategy, req.Strategy),
		Model:         anchor.Model,
	}
	if strings.TrimSpace(composed.Model) == "" {
		composed.Model = req.Model
	}
	if len(mergedParams) > 0 {
		composed.Parameters = mergedParams
	}

	return ComposeResponse{
		Candidate:         composed,
		SourceProposalIDs: sources,
		Rationale:         "composed from training trace metrics: " + strings.Join(notes, "; "),
		TokensUsed:        max(0, c.TokensPerCall),
		Model:             composed.Model,
	}, nil
}

func composedStrategyName(anchorStrategy, fallbackStrategy string) string {
	base := strings.TrimSpace(anchorStrategy)
	if base == "" {
		base = strings.TrimSpace(fallbackStrategy)
	}
	if base == "" {
		return "composed"
	}
	if strings.HasSuffix(base, "+composed") {
		return base
	}
	return base + "+composed"
}

func runTrainingEvaluation(ctx context.Context, manifestID, candidateID string, runner CandidateRunner, cfg CandidateConfig, training []Fixture) Evaluation {
	evaluation := Evaluation{
		CandidateID: candidateID,
		Cases:       make([]CaseResult, 0, len(training)),
	}
	for _, source := range training {
		fixture := source
		fixture.Payload = slices.Clone(source.Payload)
		var trace Trace
		var err error
		if ctxErr := ctx.Err(); ctxErr != nil {
			err = ctxErr
		} else {
			trace, err = runner.Run(ctx, cloneCandidateConfig(cfg), fixture)
		}
		if trace.SchemaVersion == "" {
			trace = NewTrace(manifestID, fixture.ID, candidateID, candidateID+"/"+fixture.ID, fixture.HashSHA256)
		}
		if trace.CandidateID == "" {
			trace.CandidateID = candidateID
		}
		if trace.TaskID == "" {
			trace.TaskID = fixture.ID
		}
		if trace.RunID == "" {
			trace.RunID = candidateID + "/" + fixture.ID
		}
		if trace.FixtureHash == "" {
			trace.FixtureHash = fixture.HashSHA256
		}
		if traceErr := trace.Validate(); traceErr != nil {
			if err == nil {
				err = traceErr
			}
			trace = NewTrace(manifestID, fixture.ID, candidateID, candidateID+"/"+fixture.ID, fixture.HashSHA256)
			trace.SetError("invalid_trace", traceErr.Error())
		}
		result := CaseResult{
			CandidateID: candidateID,
			FixtureID:   fixture.ID,
			Holdout:     false,
			Trace:       trace,
		}
		if err != nil {
			result.Error = err.Error()
			result.Trace.SetError("adapter_failed", err.Error())
		}
		evaluation.Cases = append(evaluation.Cases, result)
	}
	evaluation.Summary = EvaluationSummary{
		CandidateID: candidateID,
		Total:       len(evaluation.Cases),
	}
	for _, cr := range evaluation.Cases {
		if cr.Error == "" {
			evaluation.Summary.Completed++
		} else {
			evaluation.Summary.Errors++
		}
	}
	return evaluation
}

func buildEvaluatedCandidate(label, origin, candidateID string, cfg CandidateConfig, eval Evaluation, isBaseline bool, dims []string, weights map[string]float64) EvaluatedCandidate {
	traces := make([]Trace, 0, len(eval.Cases))
	for _, cr := range eval.Cases {
		if cr.Holdout {
			continue
		}
		traces = append(traces, cr.Trace)
	}
	values, tm := AggregateTraceMetrics(traces)
	cand := EvaluatedCandidate{
		Label:       label,
		Origin:      origin,
		CandidateID: candidateID,
		IsBaseline:  isBaseline,
		Config:      cloneCandidateConfig(cfg),
		Evaluation:  eval,
		Metrics: MetricSummary{
			Values:       values,
			PresentCount: len(values),
			TraceMetrics: tm,
		},
	}
	ranks := RankCandidates([]EvaluatedCandidate{cand}, dims, weights)
	if len(ranks) == 1 {
		cand.Metrics.CompositeScore = ranks[0].CompositeScore
		cand.Metrics.PresentCount = ranks[0].PresentCount
		cand.Metrics.Missing = append([]string(nil), ranks[0].Missing...)
		cand.Metrics.ActiveDimensions = activeDimsFromRank(ranks[0])
	}
	return cand
}

func activeDimsFromRank(r CandidateRank) []string {
	if len(r.Values) == 0 {
		return nil
	}
	out := make([]string, 0, len(r.Values))
	for _, d := range AllMetricDimensions {
		if _, ok := r.Values[d]; ok {
			out = append(out, d)
		}
	}
	return out
}

func isEmptyCandidate(cfg CandidateConfig) bool {
	return strings.TrimSpace(cfg.PromptVersion) == "" &&
		strings.TrimSpace(cfg.Strategy) == "" &&
		strings.TrimSpace(cfg.Model) == "" &&
		len(cfg.Parameters) == 0
}

func validateProposedCandidate(cfg CandidateConfig, holdout HoldoutFilter) error {
	if err := ValidateCandidateConfig(cfg); err != nil {
		return err
	}
	if err := holdout.AssertNoHoldoutLeak(cfg); err != nil {
		return err
	}
	return nil
}

func sanitizeEvaluatedCandidateForEvidence(c EvaluatedCandidate, holdout HoldoutFilter) EvaluatedCandidate {
	out := cloneEvaluatedCandidate(c)
	if sanitized := SanitizeTrainingEvaluation(&out.Evaluation, holdout); sanitized != nil {
		out.Evaluation = *sanitized
	}
	return out
}

func sanitizeEvaluatedCandidatesForEvidence(in []EvaluatedCandidate, holdout HoldoutFilter) []EvaluatedCandidate {
	out := make([]EvaluatedCandidate, len(in))
	for i := range in {
		out[i] = sanitizeEvaluatedCandidateForEvidence(in[i], holdout)
	}
	return out
}

func sanitizeProposalEntriesForEvidence(in []ProposalEntry, holdout HoldoutFilter) []ProposalEntry {
	if len(in) == 0 {
		return nil
	}
	out := make([]ProposalEntry, len(in))
	for i, p := range in {
		p.Candidate = cloneCandidateConfig(p.Candidate)
		p.Rationale = stripGraderVerdictText(p.Rationale)
		p.Error = stripGraderVerdictText(p.Error)
		if p.Evaluated != nil {
			copied := sanitizeEvaluatedCandidateForEvidence(*p.Evaluated, holdout)
			p.Evaluated = &copied
		}
		out[i] = p
	}
	return out
}

func cloneCandidateRanks(in []CandidateRank) []CandidateRank {
	if len(in) == 0 {
		return nil
	}
	out := make([]CandidateRank, len(in))
	for i, r := range in {
		if r.Values != nil {
			vals := make(map[string]float64, len(r.Values))
			for k, v := range r.Values {
				vals[k] = v
			}
			r.Values = vals
		}
		if r.Missing != nil {
			r.Missing = append([]string(nil), r.Missing...)
		}
		out[i] = r
	}
	return out
}

func remainingBudget(usage BudgetUsage, elapsed time.Duration) BudgetUsage {
	out := usage
	elapsedMs := elapsed.Milliseconds()
	if elapsedMs < 0 {
		elapsedMs = 0
	}
	out.ElapsedMs = elapsedMs
	return out
}

func cloneEvaluatedCandidate(c EvaluatedCandidate) EvaluatedCandidate {
	out := c
	out.Config = cloneCandidateConfig(c.Config)
	if c.Metrics.Values != nil {
		out.Metrics.Values = make(map[string]float64, len(c.Metrics.Values))
		for k, v := range c.Metrics.Values {
			out.Metrics.Values[k] = v
		}
	}
	out.Metrics.Missing = append([]string(nil), c.Metrics.Missing...)
	out.Metrics.ActiveDimensions = append([]string(nil), c.Metrics.ActiveDimensions...)
	if len(c.Evaluation.Cases) > 0 {
		out.Evaluation.Cases = make([]CaseResult, len(c.Evaluation.Cases))
		for i, cr := range c.Evaluation.Cases {
			cr.Trace = CloneTrace(cr.Trace)
			out.Evaluation.Cases[i] = cr
		}
	}
	return out
}
