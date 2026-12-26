package harness

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio.local/apps/agent/exploration"
	"folio.local/apps/agent/roleplay"
)

const (
	defaultStagingTimeout   = 45 * time.Second
	maxStagingResponseBytes = 2 * 1024 * 1024
)

// StagingCompletionRequest is the provider-agnostic prompt payload sent during
// staging evaluation. It is never wired into online roleplay or exploration.
type StagingCompletionRequest struct {
	TaskFamily  string
	CaseID      string
	CandidateID string
	Model       string
	System      string
	Input       string
	Stream      bool
}

// StagingCompletionResponse holds the model output and measured TTFT / total
// latency for one staging call.
type StagingCompletionResponse struct {
	ReceiptID    string
	Model        string
	Text         string
	TTFTMs       int64
	TotalMs      int64
	PromptTokens int
	OutputTokens int
}

// StagingProvider is the injectable provider interface used exclusively by the
// staging evaluation runner and CLI.
type StagingProvider interface {
	Complete(ctx context.Context, req StagingCompletionRequest, onDelta func(string) error) (StagingCompletionResponse, error)
}

type StagingProviderFunc func(context.Context, StagingCompletionRequest, func(string) error) (StagingCompletionResponse, error)

func (f StagingProviderFunc) Complete(ctx context.Context, req StagingCompletionRequest, onDelta func(string) error) (StagingCompletionResponse, error) {
	return f(ctx, req, onDelta)
}

// StagingGatewayConfig configures a real OpenAI-compatible or Magpie gateway
// for staging evaluation. APIKey is excluded from JSON serialization and never
// emitted into artifacts or logs.
type StagingGatewayConfig struct {
	BaseURL        string        `json:"baseUrl"`
	APIKey         string        `json:"-"`
	Model          string        `json:"model"`
	Timeout        time.Duration `json:"timeout"`
	APIStyle       string        `json:"apiStyle"` // "auto" (default -> chat_completions), "chat_completions", or "responses"
	EnableThinking *bool         `json:"enableThinking,omitempty"`
	HTTPClient     *http.Client  `json:"-"`
}

// LoadStagingGatewayConfigFromEnv reads staging gateway settings from
// environment variables and fails closed whenever base URL, API key, model, or
// timeout are missing or invalid. It never falls back to a canned model.
func LoadStagingGatewayConfigFromEnv(getenv func(string) string) (StagingGatewayConfig, error) {
	if getenv == nil {
		return StagingGatewayConfig{}, errors.New("staging config: getenv function is required")
	}
	firstNonEmpty := func(keys ...string) string {
		for _, k := range keys {
			if v := strings.TrimSpace(getenv(k)); v != "" {
				return v
			}
		}
		return ""
	}
	cfg := StagingGatewayConfig{
		// Only explicitly staging-scoped variables are accepted. Reading generic
		// MAGPIE_* variables here could accidentally send fixtures to production.
		BaseURL:  firstNonEmpty("FOLIO_HARNESS_STAGING_BASE_URL", "MAGPIE_STAGING_BASE_URL"),
		APIKey:   firstNonEmpty("FOLIO_HARNESS_STAGING_API_KEY", "MAGPIE_STAGING_API_KEY"),
		Model:    firstNonEmpty("FOLIO_HARNESS_STAGING_MODEL", "MAGPIE_STAGING_MODEL"),
		APIStyle: strings.ToLower(firstNonEmpty("FOLIO_HARNESS_STAGING_API_STYLE")),
		Timeout:  defaultStagingTimeout,
	}
	if rawTimeout := firstNonEmpty("FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS"); rawTimeout != "" {
		sec, err := strconv.Atoi(rawTimeout)
		if err != nil || sec <= 0 {
			return StagingGatewayConfig{}, fmt.Errorf("staging config: FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS must be a positive integer")
		}
		cfg.Timeout = time.Duration(sec) * time.Second
	}
	if rawThinking := strings.ToLower(firstNonEmpty("FOLIO_HARNESS_STAGING_ENABLE_THINKING")); rawThinking != "" {
		switch rawThinking {
		case "auto":
			cfg.EnableThinking = nil
		case "true":
			v := true
			cfg.EnableThinking = &v
		case "false":
			v := false
			cfg.EnableThinking = &v
		default:
			return StagingGatewayConfig{}, fmt.Errorf("staging config: FOLIO_HARNESS_STAGING_ENABLE_THINKING must be true, false, or auto")
		}
	}
	if err := cfg.Validate(); err != nil {
		return StagingGatewayConfig{}, err
	}
	return cfg, nil
}

// Validate enforces fail-closed staging gateway configuration.
func (c StagingGatewayConfig) Validate() error {
	base := strings.TrimSpace(c.BaseURL)
	if base == "" {
		return errors.New("staging config: base URL is required (set FOLIO_HARNESS_STAGING_BASE_URL or MAGPIE_STAGING_BASE_URL)")
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Host == "" {
		return errors.New("staging config: invalid base URL")
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("staging config: base URL must not contain credentials, query, or fragment")
	}
	host := strings.ToLower(parsed.Hostname())
	isLocal := host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "host.docker.internal"
	if parsed.Scheme != "https" && !(parsed.Scheme == "http" && isLocal) {
		return errors.New("staging config: base URL must use https (or loopback http for local staging)")
	}
	if strings.TrimSpace(c.APIKey) == "" {
		return errors.New("staging config: API key is required (set FOLIO_HARNESS_STAGING_API_KEY or MAGPIE_STAGING_API_KEY)")
	}
	if strings.TrimSpace(c.Model) == "" {
		return errors.New("staging config: model is required (set FOLIO_HARNESS_STAGING_MODEL or MAGPIE_STAGING_MODEL)")
	}
	if c.Timeout <= 0 {
		return errors.New("staging config: timeout must be positive")
	}
	switch strings.ToLower(strings.TrimSpace(c.APIStyle)) {
	case "", "auto", "chat_completions", "responses":
	default:
		return fmt.Errorf("staging config: unsupported apiStyle %q", c.APIStyle)
	}
	return nil
}

// HTTPStagingProvider calls a real OpenAI-compatible (/chat/completions) or
// Magpie (/responses) HTTP gateway with strict fail-closed timeout and
// redirect-blocking behavior.
type HTTPStagingProvider struct {
	config StagingGatewayConfig
	client *http.Client
	now    func() time.Time
}

// NewHTTPStagingProvider constructs a validated staging HTTP provider.
func NewHTTPStagingProvider(cfg StagingGatewayConfig) (*HTTPStagingProvider, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if cfg.APIStyle == "" || cfg.APIStyle == "auto" {
		cfg.APIStyle = "chat_completions"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	return &HTTPStagingProvider{
		config: cfg,
		client: client,
		now:    time.Now,
	}, nil
}

func (p *HTTPStagingProvider) Complete(ctx context.Context, req StagingCompletionRequest, onDelta func(string) error) (StagingCompletionResponse, error) {
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.config.Model
	}
	callCtx, cancel := context.WithTimeout(ctx, p.config.Timeout)
	defer cancel()

	var endpoint string
	var payload any
	if p.config.APIStyle == "responses" {
		endpoint = p.config.BaseURL + "/responses"
		payload = map[string]any{
			"model":        model,
			"instructions": req.System,
			"input":        req.Input,
			"stream":       req.Stream,
		}
	} else {
		endpoint = p.config.BaseURL + "/chat/completions"
		messages := make([]map[string]string, 0, 2)
		if strings.TrimSpace(req.System) != "" {
			messages = append(messages, map[string]string{"role": "system", "content": req.System})
		}
		messages = append(messages, map[string]string{"role": "user", "content": req.Input})
		body := map[string]any{
			"model":    model,
			"messages": messages,
			"stream":   req.Stream,
		}
		if p.config.EnableThinking != nil {
			body["enable_thinking"] = *p.config.EnableThinking
		}
		payload = body
	}

	rawBody, err := json.Marshal(payload)
	if err != nil {
		return StagingCompletionResponse{}, fmt.Errorf("staging provider: marshal request: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, endpoint, bytes.NewReader(rawBody))
	if err != nil {
		return StagingCompletionResponse{}, p.safeError(fmt.Errorf("staging provider: build request: %w", err))
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream, application/json")
	httpReq.Header.Set("Authorization", "Bearer "+p.config.APIKey)

	started := p.now()
	resp, err := p.client.Do(httpReq)
	if err != nil {
		return StagingCompletionResponse{TotalMs: maxInt64(0, p.now().Sub(started).Milliseconds())}, p.safeError(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		msg := p.scrub(fmt.Sprintf("staging provider: upstream HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet))))
		return StagingCompletionResponse{TotalMs: maxInt64(0, p.now().Sub(started).Milliseconds())}, errors.New(msg)
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "text/event-stream") || req.Stream {
		return p.readStream(resp.Body, started, model, onDelta)
	}
	return p.readJSON(resp.Body, started, model, onDelta)
}

func (p *HTTPStagingProvider) readJSON(body io.Reader, started time.Time, fallbackModel string, onDelta func(string) error) (StagingCompletionResponse, error) {
	raw, err := io.ReadAll(io.LimitReader(body, maxStagingResponseBytes+1))
	if err != nil {
		return StagingCompletionResponse{TotalMs: maxInt64(0, p.now().Sub(started).Milliseconds())}, p.safeError(err)
	}
	if len(raw) > maxStagingResponseBytes {
		return StagingCompletionResponse{TotalMs: maxInt64(0, p.now().Sub(started).Milliseconds())}, errors.New("staging provider: response exceeded byte limit")
	}
	elapsed := maxInt64(0, p.now().Sub(started).Milliseconds())
	out := StagingCompletionResponse{Model: fallbackModel, TTFTMs: elapsed, TotalMs: elapsed}

	if p.config.APIStyle == "responses" {
		var parsed struct {
			ID         string `json:"id"`
			Model      string `json:"model"`
			OutputText string `json:"output_text"`
			Output     []struct {
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"output"`
			Usage struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return out, errors.New("staging provider: invalid responses JSON")
		}
		out.ReceiptID = parsed.ID
		if strings.TrimSpace(parsed.Model) != "" {
			out.Model = parsed.Model
		}
		out.PromptTokens = parsed.Usage.InputTokens
		out.OutputTokens = parsed.Usage.OutputTokens
		text := parsed.OutputText
		if text == "" {
			var b strings.Builder
			for _, item := range parsed.Output {
				for _, part := range item.Content {
					if part.Text != "" {
						b.WriteString(part.Text)
					}
				}
			}
			text = b.String()
		}
		out.Text = text
	} else {
		var parsed struct {
			ID      string `json:"id"`
			Model   string `json:"model"`
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
			Usage struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return out, errors.New("staging provider: invalid chat completions JSON")
		}
		out.ReceiptID = parsed.ID
		if strings.TrimSpace(parsed.Model) != "" {
			out.Model = parsed.Model
		}
		out.PromptTokens = parsed.Usage.PromptTokens
		out.OutputTokens = parsed.Usage.CompletionTokens
		if len(parsed.Choices) > 0 {
			out.Text = parsed.Choices[0].Message.Content
		}
	}

	if strings.TrimSpace(out.Text) == "" {
		return out, errors.New("staging provider: empty completion text")
	}
	if onDelta != nil {
		if err := onDelta(out.Text); err != nil {
			return out, err
		}
	}
	return out, nil
}

func (p *HTTPStagingProvider) readStream(body io.Reader, started time.Time, fallbackModel string, onDelta func(string) error) (StagingCompletionResponse, error) {
	limited := io.LimitReader(body, maxStagingResponseBytes+1)
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 0, 64*1024), maxStagingResponseBytes)

	out := StagingCompletionResponse{Model: fallbackModel, TTFTMs: -1}
	var textBuf strings.Builder
	var bytesRead int

	for scanner.Scan() {
		line := scanner.Text()
		bytesRead += len(line) + 1
		if bytesRead > maxStagingResponseBytes {
			out.TotalMs = maxInt64(0, p.now().Sub(started).Milliseconds())
			if out.TTFTMs < 0 {
				out.TTFTMs = 0
			}
			return out, errors.New("staging provider: stream exceeded byte limit")
		}
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, ":") {
			continue
		}
		if !strings.HasPrefix(trimmed, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(trimmed, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}

		var delta string
		if p.config.APIStyle == "responses" {
			var ev struct {
				Type     string `json:"type"`
				Delta    string `json:"delta"`
				Response struct {
					ID    string `json:"id"`
					Model string `json:"model"`
					Usage struct {
						InputTokens  int `json:"input_tokens"`
						OutputTokens int `json:"output_tokens"`
					} `json:"usage"`
				} `json:"response"`
			}
			if err := json.Unmarshal([]byte(data), &ev); err != nil {
				continue
			}
			if ev.Response.ID != "" {
				out.ReceiptID = ev.Response.ID
			}
			if ev.Response.Model != "" {
				out.Model = ev.Response.Model
			}
			if ev.Response.Usage.InputTokens > 0 {
				out.PromptTokens = ev.Response.Usage.InputTokens
			}
			if ev.Response.Usage.OutputTokens > 0 {
				out.OutputTokens = ev.Response.Usage.OutputTokens
			}
			if ev.Type == "response.output_text.delta" {
				delta = ev.Delta
			}
		} else {
			var ev struct {
				ID      string `json:"id"`
				Model   string `json:"model"`
				Choices []struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
				} `json:"choices"`
				Usage struct {
					PromptTokens     int `json:"prompt_tokens"`
					CompletionTokens int `json:"completion_tokens"`
				} `json:"usage"`
			}
			if err := json.Unmarshal([]byte(data), &ev); err != nil {
				continue
			}
			if ev.ID != "" {
				out.ReceiptID = ev.ID
			}
			if ev.Model != "" {
				out.Model = ev.Model
			}
			if ev.Usage.PromptTokens > 0 {
				out.PromptTokens = ev.Usage.PromptTokens
			}
			if ev.Usage.CompletionTokens > 0 {
				out.OutputTokens = ev.Usage.CompletionTokens
			}
			if len(ev.Choices) > 0 {
				delta = ev.Choices[0].Delta.Content
			}
		}

		if delta != "" {
			if out.TTFTMs < 0 {
				out.TTFTMs = maxInt64(0, p.now().Sub(started).Milliseconds())
			}
			textBuf.WriteString(delta)
			if onDelta != nil {
				if err := onDelta(delta); err != nil {
					out.TotalMs = maxInt64(0, p.now().Sub(started).Milliseconds())
					if out.TTFTMs < 0 {
						out.TTFTMs = 0
					}
					return out, err
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		out.TotalMs = maxInt64(0, p.now().Sub(started).Milliseconds())
		if out.TTFTMs < 0 {
			out.TTFTMs = 0
		}
		return out, p.safeError(err)
	}
	out.Text = textBuf.String()
	out.TotalMs = maxInt64(0, p.now().Sub(started).Milliseconds())
	if out.TTFTMs < 0 {
		out.TTFTMs = out.TotalMs
	}
	if strings.TrimSpace(out.Text) == "" {
		return out, errors.New("staging provider: empty streamed completion")
	}
	return out, nil
}

func (p *HTTPStagingProvider) scrub(text string) string {
	if key := strings.TrimSpace(p.config.APIKey); key != "" {
		text = strings.ReplaceAll(text, key, "[REDACTED]")
	}
	return redactText(text)
}

func (p *HTTPStagingProvider) safeError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return err
	}
	return errors.New(p.scrub(err.Error()))
}

// StagingPolicy defines staging pass/fail gates independent of offline smoke tests.
type StagingPolicy struct {
	MaxErrorRate            float64 `json:"maxErrorRate"`
	MaxTimeoutRate          float64 `json:"maxTimeoutRate"`
	MaxP95LatencyMs         float64 `json:"maxP95LatencyMs"`
	MaxP95TTFTMs            float64 `json:"maxP95TtftMs"`
	MaxHoldoutErrors        int     `json:"maxHoldoutErrors"`
	RequireNonNegativeDelta bool    `json:"requireNonNegativeDelta"`
}

// DefaultStagingPolicy returns fail-closed staging thresholds.
func DefaultStagingPolicy() StagingPolicy {
	return StagingPolicy{
		MaxErrorRate:            0.05,
		MaxTimeoutRate:          0.05,
		MaxP95LatencyMs:         30_000,
		MaxP95TTFTMs:            10_000,
		MaxHoldoutErrors:        0,
		RequireNonNegativeDelta: true,
	}
}

// StagingEvalOptions configures a real staging pairwise evaluation run.
type StagingEvalOptions struct {
	RunID               string
	Source              string // defaults to "staging"
	Model               string // overrides model name recorded on baseline/candidate if unset
	EvolutionRounds     int    // 0 preserves legacy single-pass staging; 1..3 runs closed-loop evolution
	BaselineConfig      *CandidateConfig
	SelectedConfig      *CandidateConfig
	RoleplayMetricsHook func(RoleplayResult) QualityMetrics
	StoryMetricsHook    func(StoryResult) QualityMetrics
	QualityGatePolicy   *QualityGatePolicy
	StagingPolicy       *StagingPolicy
	Now                 func() time.Time

	// Shared by the sequential baseline and candidate evaluations of one run.
	roleJudgeScores map[roleJudgeKey]QualityMetrics
}

type roleJudgeKey struct {
	fixtureID, payloadHash string
}

// EvaluateStaging runs baseline and selected candidate against the fixed
// manifest and fixture set (training + holdout) through the injected
// StagingProvider, producing an immutable, signed EvalArtifact.
func EvaluateStaging(
	ctx context.Context,
	manifest Manifest,
	set FixtureSet,
	provider StagingProvider,
	opts StagingEvalOptions,
) (EvalArtifact, error) {
	if err := manifest.ValidateFixtureSet(set); err != nil {
		return EvalArtifact{}, err
	}
	if provider == nil {
		return EvalArtifact{}, errors.New("staging eval: provider is required (fail closed)")
	}
	if manifest.TaskFamily != "role-dialogue" && manifest.TaskFamily != "story-qa" {
		return EvalArtifact{}, fmt.Errorf("staging eval: unsupported taskFamily %q", manifest.TaskFamily)
	}
	if manifest.Budget.MaxCases < len(set.Fixtures)+len(set.Holdout) {
		return EvalArtifact{}, fmt.Errorf("staging eval: fixture count %d exceeds maxCases %d", len(set.Fixtures)+len(set.Holdout), manifest.Budget.MaxCases)
	}
	if opts.EvolutionRounds != 0 {
		if opts.EvolutionRounds < 1 || opts.EvolutionRounds > 3 {
			return EvalArtifact{}, fmt.Errorf("staging eval: evolutionRounds must be 0 or in 1..3, got %d", opts.EvolutionRounds)
		}
		if !isRoleDialogueV2(manifest.TaskFamily, set.ID) && manifest.TaskFamily != "story-qa" {
			return EvalArtifact{}, fmt.Errorf("staging eval: evolutionRounds is only supported for role-dialogue-v2 and story-qa, got taskFamily=%q fixtureSetId=%q", manifest.TaskFamily, set.ID)
		}
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	source := strings.TrimSpace(opts.Source)
	if source == "" {
		source = "staging"
	}

	holdoutFilter := NewHoldoutFilter(manifest, set)
	forcedModel := strings.TrimSpace(opts.Model)
	modelName := forcedModel
	if modelName == "" {
		modelName = strings.TrimSpace(manifest.Candidate.Model)
	}
	if modelName == "" {
		modelName = strings.TrimSpace(manifest.Runtime.Model)
	}

	baselineCfg := CandidateConfig{
		PromptVersion: manifest.PromptBundle.ID,
		Strategy:      "baseline",
		Model:         modelName,
	}
	if opts.BaselineConfig != nil {
		baselineCfg = cloneCandidateConfig(*opts.BaselineConfig)
		if forcedModel != "" || strings.TrimSpace(baselineCfg.Model) == "" {
			baselineCfg.Model = modelName
		}
	}
	if err := validateProposedCandidate(baselineCfg, holdoutFilter); err != nil {
		return EvalArtifact{}, fmt.Errorf("staging eval: invalid baseline config: %w", err)
	}

	selectedCfg := cloneCandidateConfig(manifest.Candidate)
	if opts.SelectedConfig != nil {
		selectedCfg = cloneCandidateConfig(*opts.SelectedConfig)
	}
	if forcedModel != "" || strings.TrimSpace(selectedCfg.Model) == "" {
		selectedCfg.Model = modelName
	}
	if err := validateProposedCandidate(selectedCfg, holdoutFilter); err != nil {
		return EvalArtifact{}, fmt.Errorf("staging eval: invalid selected config: %w", err)
	}

	baselineCandidateID := StableCandidateID(manifest.ID, baselineCfg)
	manifestHash := manifest.Hash()
	trainingHash := TrainingFixturesHash(set.Fixtures)

	roleDialogueV2 := isRoleDialogueV2(manifest.TaskFamily, set.ID)
	if roleDialogueV2 {
		opts.roleJudgeScores = make(map[roleJudgeKey]QualityMetrics)
	}
	metricDims := AllMetricDimensions
	if manifest.ProposeCompose != nil && len(manifest.ProposeCompose.Metrics) > 0 {
		metricDims = append([]string(nil), manifest.ProposeCompose.Metrics...)
	}
	if roleDialogueV2 {
		metricDims = append(append([]string(nil), metricDims...), RoleDialogueV2Metrics...)
	}
	var metricWeights map[string]float64
	if manifest.ProposeCompose != nil && len(manifest.ProposeCompose.Weights) > 0 {
		metricWeights = manifest.ProposeCompose.Weights
	}
	gatePolicy := DefaultQualityGatePolicy()
	if opts.QualityGatePolicy != nil {
		gatePolicy = *opts.QualityGatePolicy
	}
	stagingPolicy := DefaultStagingPolicy()
	if opts.StagingPolicy != nil {
		stagingPolicy = *opts.StagingPolicy
	}

	if opts.EvolutionRounds > 0 {
		return evaluateStagingEvolution(ctx, stagingEvolutionParams{
			manifest:            manifest,
			set:                 set,
			provider:            provider,
			opts:                opts,
			nowFn:               nowFn,
			source:              source,
			holdoutFilter:       holdoutFilter,
			baselineCfg:         baselineCfg,
			seedCfg:             selectedCfg,
			baselineCandidateID: baselineCandidateID,
			manifestHash:        manifestHash,
			trainingHash:        trainingHash,
			metricDims:          metricDims,
			metricWeights:       metricWeights,
			gatePolicy:          gatePolicy,
			stagingPolicy:       stagingPolicy,
		})
	}

	selectedCandidateID := StableCandidateID(manifest.ID, selectedCfg)
	baselineTiming := newTimingRecorder()
	candidateTiming := newTimingRecorder()
	baselineRunner, err := buildStagingRunner(manifest, set.ID, provider, baselineTiming, opts)
	if err != nil {
		return EvalArtifact{}, err
	}
	candidateRunner, err := buildStagingRunner(manifest, set.ID, provider, candidateTiming, opts)
	if err != nil {
		return EvalArtifact{}, err
	}

	training := cloneFixtures(set.Fixtures)
	holdout := selectHoldout(set, manifest.Holdout.IDs)
	baseEval := runEvaluation(ctx, manifest.ID, baselineCandidateID, baselineRunner, baselineCfg, training, holdout)
	candEval := runEvaluation(ctx, manifest.ID, selectedCandidateID, candidateRunner, selectedCfg, training, holdout)

	return assembleStagingArtifact(stagingArtifactInput{
		manifest:            manifest,
		set:                 set,
		manifestHash:        manifestHash,
		trainingHash:        trainingHash,
		source:              source,
		optsRunID:           opts.RunID,
		nowFn:               nowFn,
		baselineCandidateID: baselineCandidateID,
		selectedCandidateID: selectedCandidateID,
		baselineCfg:         baselineCfg,
		selectedCfg:         selectedCfg,
		baseEval:            baseEval,
		candEval:            candEval,
		baselineTiming:      baselineTiming,
		candidateTiming:     candidateTiming,
		metricDims:          metricDims,
		metricWeights:       metricWeights,
		gatePolicy:          gatePolicy,
		stagingPolicy:       stagingPolicy,
	})
}

type stagingArtifactInput struct {
	manifest            Manifest
	set                 FixtureSet
	manifestHash        string
	trainingHash        string
	source              string
	optsRunID           string
	nowFn               func() time.Time
	baselineCandidateID string
	selectedCandidateID string
	baselineCfg         CandidateConfig
	selectedCfg         CandidateConfig
	baseEval            Evaluation
	candEval            Evaluation
	baselineTiming      *timingRecorder
	candidateTiming     *timingRecorder
	metricDims          []string
	metricWeights       map[string]float64
	gatePolicy          QualityGatePolicy
	stagingPolicy       StagingPolicy
	evolution           *EvolutionSummary
	ranHoldout          bool
	technicalFailure    bool
}

func assembleStagingArtifact(in stagingArtifactInput) (EvalArtifact, error) {
	roleDialogueV2 := isRoleDialogueV2(in.manifest.TaskFamily, in.set.ID)
	runID := strings.TrimSpace(in.optsRunID)
	if runID == "" {
		runID = stableStagingRunID(in.manifestHash, in.set.ID, in.trainingHash, in.baselineCandidateID, in.selectedCandidateID)
	}

	ab := ABResult{
		ManifestID: in.manifest.ID,
		Baseline:   in.baseEval,
		Candidate:  in.candEval,
		Comparison: ABComparison{
			BaselineCompleted:  in.baseEval.Summary.Completed,
			CandidateCompleted: in.candEval.Summary.Completed,
			BaselineErrors:     in.baseEval.Summary.Errors,
			CandidateErrors:    in.candEval.Summary.Errors,
		},
	}

	baseSide, baseDigests := summarizeStagingSide("baseline", in.baseEval, in.baselineTiming, in.metricDims, in.metricWeights)
	candSide, candDigests := summarizeStagingSide("candidate", in.candEval, in.candidateTiming, in.metricDims, in.metricWeights)
	pairwise := buildPairwiseSummary(in.baseEval, in.candEval, in.baselineTiming, in.candidateTiming, in.metricDims, in.metricWeights, baseSide, candSide)

	// Recompute canonical pool-level composite scores across baseline + candidate
	// using all staging cases (training + holdout) so qualityGate and pairwise
	// metrics share the exact same active dimensions.
	baseEvalCand := EvaluatedCandidate{
		Label:       "baseline",
		Origin:      "baseline",
		CandidateID: in.baselineCandidateID,
		IsBaseline:  true,
		Config:      cloneCandidateConfig(in.baselineCfg),
		Evaluation:  in.baseEval,
		Metrics: MetricSummary{
			Values:       cloneFloatMap(baseSide.Metrics),
			PresentCount: len(baseSide.Metrics),
			TraceMetrics: traceMetricsFromMap(baseSide.Metrics),
		},
	}
	candEvalCand := EvaluatedCandidate{
		Label:       "candidate",
		Origin:      "staging",
		CandidateID: in.selectedCandidateID,
		IsBaseline:  false,
		Config:      cloneCandidateConfig(in.selectedCfg),
		Evaluation:  in.candEval,
		Metrics: MetricSummary{
			Values:       cloneFloatMap(candSide.Metrics),
			PresentCount: len(candSide.Metrics),
			TraceMetrics: traceMetricsFromMap(candSide.Metrics),
		},
	}
	poolRanks := RankCandidates([]EvaluatedCandidate{baseEvalCand, candEvalCand}, in.metricDims, in.metricWeights)
	for _, r := range poolRanks {
		if r.CandidateID == in.baselineCandidateID {
			baseEvalCand.Metrics.CompositeScore = r.CompositeScore
			baseEvalCand.Metrics.PresentCount = r.PresentCount
			baseEvalCand.Metrics.Missing = append([]string(nil), r.Missing...)
			baseSide.Composite = r.CompositeScore
		}
		if r.CandidateID == in.selectedCandidateID {
			candEvalCand.Metrics.CompositeScore = r.CompositeScore
			candEvalCand.Metrics.PresentCount = r.PresentCount
			candEvalCand.Metrics.Missing = append([]string(nil), r.Missing...)
			candSide.Composite = r.CompositeScore
		}
	}
	pairwise.CompositeDelta = roundScore(candSide.Composite - baseSide.Composite)

	genForGate := GenerateResult{
		ManifestID:   in.manifest.ID,
		ComposeRunID: runID,
		Baseline:     baseEvalCand,
		Selected:     candEvalCand,
	}
	qualityGate := EvaluateQualityGate(genForGate, ab, in.gatePolicy)
	completenessReasons, baselineComplete, requiredMetricsComplete, holdoutNoRegression := evaluateStagingCompleteness(in.manifest.TaskFamily, in.set.ID, in.baseEval, in.candEval, pairwise)
	qualityGate.Checks["baselineComplete"] = baselineComplete
	qualityGate.Checks["requiredMetricsComplete"] = requiredMetricsComplete
	qualityGate.Checks["holdoutNoRegression"] = holdoutNoRegression
	if !baselineComplete || !requiredMetricsComplete || !holdoutNoRegression {
		qualityGate.Status = "FAIL"
		for _, extra := range []struct {
			name string
			ok   bool
		}{
			{"baselineComplete", baselineComplete},
			{"holdoutNoRegression", holdoutNoRegression},
			{"requiredMetricsComplete", requiredMetricsComplete},
		} {
			if !extra.ok {
				qualityGate.Reasons = append(qualityGate.Reasons, fmt.Sprintf("%s check failed", extra.name))
			}
		}
		slices.Sort(qualityGate.Reasons)
	}
	if roleDialogueV2 {
		dimChecks := evaluateRoleDialogueV2DimensionGates(baseSide.Metrics, candSide.Metrics)
		holdout := roleDialogueV2DimGate{checkName: roleHoldoutCheck, ok: true}
		if err := roleHoldoutError(baseSide, candSide, pairwise); err != nil {
			holdout.ok, holdout.reason = false, err.Error()
		}
		dimChecks = append(dimChecks, holdout)
		for _, dc := range dimChecks {
			qualityGate.Checks[dc.checkName] = dc.ok
			if !dc.ok {
				qualityGate.Status = "FAIL"
				qualityGate.Reasons = append(qualityGate.Reasons, dc.reason)
				completenessReasons = append(completenessReasons, dc.reason)
			}
		}
		slices.Sort(qualityGate.Reasons)
		slices.Sort(completenessReasons)
	}

	if in.evolution != nil {
		evoDimChecks := evaluateEvolutionOverallDimensionGates(in.manifest.TaskFamily, in.set.ID, baseSide.Metrics, candSide.Metrics)
		for _, dc := range evoDimChecks {
			qualityGate.Checks[dc.checkName] = dc.ok
			if !dc.ok {
				qualityGate.Status = "FAIL"
				qualityGate.Reasons = append(qualityGate.Reasons, dc.reason)
				completenessReasons = append(completenessReasons, dc.reason)
			}
		}
		if in.ranHoldout {
			holdoutMeansOK, holdoutMeanReasons := evaluateHoldoutGroupMetricMeans(in.manifest.TaskFamily, in.set.ID, in.baseEval, in.candEval)
			qualityGate.Checks["holdoutMetricsNoRegression"] = holdoutMeansOK
			if !holdoutMeansOK {
				qualityGate.Status = "FAIL"
				qualityGate.Reasons = append(qualityGate.Reasons, holdoutMeanReasons...)
				completenessReasons = append(completenessReasons, holdoutMeanReasons...)
			}
		} else {
			qualityGate.Checks["holdoutMetricsNoRegression"] = false
			qualityGate.Status = "FAIL"
			qualityGate.Reasons = append(qualityGate.Reasons, "holdoutMetricsNoRegression check failed")
		}
		slices.Sort(qualityGate.Reasons)
		slices.Sort(completenessReasons)
	}

	stagingStatus, stagingReasons := evaluateStagingGate(candSide, pairwise, in.stagingPolicy, completenessReasons)

	if in.evolution != nil {
		if in.ranHoldout {
			perfOrTechFailed := in.technicalFailure ||
				!baselineComplete ||
				!requiredMetricsComplete ||
				candSide.ErrorRate > in.stagingPolicy.MaxErrorRate ||
				candSide.TimeoutRate > in.stagingPolicy.MaxTimeoutRate ||
				candSide.HoldoutErrors > in.stagingPolicy.MaxHoldoutErrors ||
				(in.stagingPolicy.MaxP95LatencyMs > 0 && candSide.Latency.Total.P95Ms > in.stagingPolicy.MaxP95LatencyMs) ||
				(in.stagingPolicy.MaxP95TTFTMs > 0 && candSide.Latency.TTFT.P95Ms > in.stagingPolicy.MaxP95TTFTMs)
			switch {
			case perfOrTechFailed:
				in.evolution.StopReason = EvolutionStopTechnical
			case qualityGate.Status != "PASS" || stagingStatus != "PASS":
				in.evolution.StopReason = EvolutionStopValidation
			default:
				in.evolution.StopReason = EvolutionStopPassed
			}
		}
		evolutionPassed := in.evolution.StopReason == EvolutionStopPassed
		qualityGate.Checks["evolutionPassed"] = evolutionPassed
		if !evolutionPassed {
			qualityGate.Status = "FAIL"
			reason := fmt.Sprintf("evolution stopReason=%s (evolutionPassed check failed)", in.evolution.StopReason)
			qualityGate.Reasons = append(qualityGate.Reasons, reason)
			slices.Sort(qualityGate.Reasons)
			if stagingStatus == "PASS" {
				stagingStatus = "FAIL"
				stagingReasons = append(stagingReasons, reason)
				slices.Sort(stagingReasons)
			}
		}
	}

	allDigests := append(baseDigests, candDigests...)
	errorTraces := 0
	holdoutTraces := 0
	for _, d := range allDigests {
		if d.Error != "" {
			errorTraces++
		}
		if d.Holdout {
			holdoutTraces++
		}
	}

	artifact := EvalArtifact{
		SchemaVersion:       ArtifactSchemaVersion,
		RunID:               runID,
		CreatedAt:           in.nowFn().UTC().Format(time.RFC3339),
		TaskFamily:          in.manifest.TaskFamily,
		Source:              in.source,
		ManifestID:          in.manifest.ID,
		ManifestHash:        in.manifestHash,
		FixtureSetID:        in.set.ID,
		TrainingHash:        in.trainingHash,
		SelectedCandidateID: in.selectedCandidateID,
		BaselineCandidateID: in.baselineCandidateID,
		CandidateConfig:     cloneCandidateConfig(in.selectedCfg),
		QualityGate:         qualityGate,
		StagingStatus:       stagingStatus,
		StagingReasons:      stagingReasons,
		BaselineSummary:     baseSide,
		CandidateSummary:    candSide,
		Pairwise:            pairwise,
		Metrics: ArtifactMetricsSummary{
			Baseline:       cloneFloatMap(baseSide.Metrics),
			Candidate:      cloneFloatMap(candSide.Metrics),
			Delta:          cloneFloatMap(pairwise.MetricDelta),
			BaselineScore:  baseSide.Composite,
			CandidateScore: candSide.Composite,
			CompositeDelta: pairwise.CompositeDelta,
		},
		Latency: ArtifactLatencySummary{
			Baseline:  baseSide.Latency,
			Candidate: candSide.Latency,
		},
		TraceSummary: ArtifactTraceSummary{
			TraceSchemaVersion: "folio-trace/v1",
			TotalTraces:        len(allDigests),
			ErrorTraces:        errorTraces,
			HoldoutTraces:      holdoutTraces,
			Cases:              allDigests,
			Evolution:          in.evolution,
		},
	}
	return FinalizeArtifact(artifact)
}

func evaluateStagingGate(cand StagingSideSummary, pairwise PairwiseSummary, policy StagingPolicy, completenessReasons []string) (string, []string) {
	var reasons []string
	reasons = append(reasons, completenessReasons...)
	if cand.Total == 0 {
		reasons = append(reasons, "no staging fixtures evaluated")
	}
	if cand.HoldoutTotal == 0 {
		reasons = append(reasons, "no holdout fixtures evaluated")
	}
	if cand.ErrorRate > policy.MaxErrorRate {
		reasons = append(reasons, fmt.Sprintf("errorRate %.4f exceeds max %.4f", cand.ErrorRate, policy.MaxErrorRate))
	}
	if cand.TimeoutRate > policy.MaxTimeoutRate {
		reasons = append(reasons, fmt.Sprintf("timeoutRate %.4f exceeds max %.4f", cand.TimeoutRate, policy.MaxTimeoutRate))
	}
	if cand.HoldoutErrors > policy.MaxHoldoutErrors {
		reasons = append(reasons, fmt.Sprintf("holdoutErrors %d exceeds max %d", cand.HoldoutErrors, policy.MaxHoldoutErrors))
	}
	if policy.MaxP95LatencyMs > 0 && cand.Latency.Total.P95Ms > policy.MaxP95LatencyMs {
		reasons = append(reasons, fmt.Sprintf("p95 total latency %.1fms exceeds max %.1fms", cand.Latency.Total.P95Ms, policy.MaxP95LatencyMs))
	}
	if policy.MaxP95TTFTMs > 0 && cand.Latency.TTFT.P95Ms > policy.MaxP95TTFTMs {
		reasons = append(reasons, fmt.Sprintf("p95 ttft %.1fms exceeds max %.1fms", cand.Latency.TTFT.P95Ms, policy.MaxP95TTFTMs))
	}
	if policy.RequireNonNegativeDelta && scoreUnits(pairwise.CompositeDelta) < 0 {
		reasons = append(reasons, fmt.Sprintf("compositeDelta %.4f regressed below baseline", pairwise.CompositeDelta))
	}
	slices.Sort(reasons)
	if len(reasons) > 0 {
		return "FAIL", reasons
	}
	return "PASS", nil
}

func isRoleDialogueV2(taskFamily, fixtureSetID string) bool {
	return taskFamily == "role-dialogue" && strings.TrimSpace(fixtureSetID) == RoleDialogueV2FixtureSetID
}

func requiredMetricsForFamily(taskFamily string) []string {
	switch taskFamily {
	case "role-dialogue":
		return RoleDialogueMetrics
	case "story-qa":
		return StoryQAMetrics
	default:
		return nil
	}
}

func requiredMetricsForRun(taskFamily, fixtureSetID string) []string {
	if isRoleDialogueV2(taskFamily, fixtureSetID) {
		return RoleDialogueV2Metrics
	}
	return requiredMetricsForFamily(taskFamily)
}

type roleDialogueV2DimGate struct {
	dim       string
	checkName string
	ok        bool
	reason    string
}

func evaluateRoleDialogueV2DimensionGates(baseMetrics, candMetrics map[string]float64) []roleDialogueV2DimGate {
	specs := []struct {
		dim       string
		checkName string
	}{
		{MetricEmpathy, "empathyNoRegression"},
		{MetricCharacterConsistency, "characterConsistencyNoRegression"},
		{MetricLiveliness, "livelinessNoRegression"},
	}
	out := make([]roleDialogueV2DimGate, 0, len(specs))
	for _, sp := range specs {
		bv, bok := baseMetrics[sp.dim]
		cv, cok := candMetrics[sp.dim]
		if !bok || !cok || !isFinite(bv) || !isFinite(cv) {
			out = append(out, roleDialogueV2DimGate{
				dim:       sp.dim,
				checkName: sp.checkName,
				ok:        false,
				reason:    fmt.Sprintf("%s average missing or invalid (baseline=%t, candidate=%t)", sp.dim, bok, cok),
			})
			continue
		}
		if scoreUnits(cv-bv) < 0 {
			out = append(out, roleDialogueV2DimGate{
				dim:       sp.dim,
				checkName: sp.checkName,
				ok:        false,
				reason:    fmt.Sprintf("%s average %.4f regressed below baseline %.4f", sp.dim, cv, bv),
			})
			continue
		}
		out = append(out, roleDialogueV2DimGate{
			dim:       sp.dim,
			checkName: sp.checkName,
			ok:        true,
		})
	}
	return out
}

func evaluateStagingCompleteness(taskFamily, fixtureSetID string, baseEval, candEval Evaluation, pairwise PairwiseSummary) (reasons []string, baselineComplete, requiredMetricsComplete, holdoutNoRegression bool) {
	required := requiredMetricsForRun(taskFamily, fixtureSetID)
	baselineComplete = baseEval.Summary.Total > 0 && baseEval.Summary.Errors == 0 && baseEval.Summary.Completed == baseEval.Summary.Total
	requiredMetricsComplete = baseEval.Summary.Total > 0 && candEval.Summary.Total > 0
	holdoutNoRegression = baseEval.Summary.HoldoutTotal > 0 && candEval.Summary.HoldoutTotal > 0 && baseEval.Summary.HoldoutErrors == 0 && candEval.Summary.HoldoutErrors == 0

	checkSide := func(side string, eval Evaluation) {
		if eval.Summary.Total == 0 {
			reasons = append(reasons, fmt.Sprintf("%s has no evaluated cases", side))
			if side == "baseline" {
				baselineComplete = false
			}
			requiredMetricsComplete = false
			return
		}
		for _, cr := range eval.Cases {
			if cr.Error != "" {
				reasons = append(reasons, fmt.Sprintf("%s case %s failed: %s", side, cr.FixtureID, redactText(cr.Error)))
				if side == "baseline" {
					baselineComplete = false
				}
				requiredMetricsComplete = false
				if cr.Holdout {
					holdoutNoRegression = false
				}
				continue
			}
			obs := ExtractTraceMetrics(cr.Trace)
			for _, dim := range required {
				v, ok := obs[dim]
				if !ok || !isFinite(v) || v < 0 || v > 1 {
					reasons = append(reasons, fmt.Sprintf("%s case %s missing or invalid metric %s", side, cr.FixtureID, dim))
					requiredMetricsComplete = false
				}
			}
		}
	}
	checkSide("baseline", baseEval)
	checkSide("candidate", candEval)

	holdoutCases := 0
	var baseHoldoutSum, candHoldoutSum float64
	for _, pc := range pairwise.Cases {
		if !pc.Holdout {
			continue
		}
		holdoutCases++
		baseHoldoutSum += pc.BaselineComposite
		candHoldoutSum += pc.CandidateComposite
		if pc.BaselineError != "" || pc.CandidateError != "" || scoreUnits(pc.CompositeDelta) < 0 {
			holdoutNoRegression = false
			reasons = append(reasons, fmt.Sprintf("holdout case %s regressed (delta=%.4f)", pc.FixtureID, pc.CompositeDelta))
		}
	}
	if holdoutCases == 0 {
		holdoutNoRegression = false
		reasons = append(reasons, "no holdout pairwise cases evaluated")
	} else if scoreUnits(candHoldoutSum-baseHoldoutSum) < 0 {
		holdoutNoRegression = false
		reasons = append(reasons, "aggregate holdout score regressed below baseline")
	}

	slices.Sort(reasons)
	return reasons, baselineComplete, requiredMetricsComplete, holdoutNoRegression
}

type requestTiming struct {
	ttftMs  int64
	totalMs int64
	failed  bool
	timeout bool
}

type caseTiming struct {
	ttftMs   int64
	totalMs  int64
	timeout  bool
	requests []requestTiming
}

type timingRecorder struct {
	mu    sync.Mutex
	byKey map[string][]requestTiming
}

func newTimingRecorder() *timingRecorder {
	return &timingRecorder{byKey: map[string][]requestTiming{}}
}

func (r *timingRecorder) record(fixtureID string, ttftMs, totalMs int64, failed, timeout bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.byKey[fixtureID] = append(r.byKey[fixtureID], requestTiming{
		ttftMs:  maxInt64(0, ttftMs),
		totalMs: maxInt64(0, totalMs),
		failed:  failed,
		timeout: timeout,
	})
}

func (r *timingRecorder) get(fixtureID string) caseTiming {
	r.mu.Lock()
	defer r.mu.Unlock()
	reqs := slices.Clone(r.byKey[fixtureID])
	if len(reqs) == 0 {
		return caseTiming{}
	}
	var ttftSum, totalSum int64
	var ttftCount, totalCount int
	var timedOut bool
	for _, req := range reqs {
		if req.timeout {
			timedOut = true
		}
		if req.ttftMs > 0 || (!req.failed && req.totalMs >= 0) {
			ttftSum += req.ttftMs
			ttftCount++
		}
		if req.totalMs > 0 || !req.failed {
			totalSum += req.totalMs
			totalCount++
		}
	}
	var avgTTFT, avgTotal int64
	if ttftCount > 0 {
		avgTTFT = int64(math.Round(float64(ttftSum) / float64(ttftCount)))
	}
	if totalCount > 0 {
		avgTotal = int64(math.Round(float64(totalSum) / float64(totalCount)))
	}
	return caseTiming{
		ttftMs:   avgTTFT,
		totalMs:  avgTotal,
		timeout:  timedOut,
		requests: reqs,
	}
}

func buildStagingRunner(manifest Manifest, fixtureSetID string, provider StagingProvider, timing *timingRecorder, opts StagingEvalOptions) (CandidateRunner, error) {
	roleDialogueV2 := isRoleDialogueV2(manifest.TaskFamily, fixtureSetID)
	switch manifest.TaskFamily {
	case "role-dialogue":
		return CandidateRunnerFunc(func(ctx context.Context, cfg CandidateConfig, fixture Fixture) (Trace, error) {
			var capturedResult RoleplayResult
			runner := RoleplayCandidateRunner{
				ManifestID:   manifest.ID,
				DefaultModel: cfg.Model,
				MetricsHook: func(res RoleplayResult) QualityMetrics {
					capturedResult = res
					if opts.RoleplayMetricsHook != nil {
						return opts.RoleplayMetricsHook(res)
					}
					return QualityMetrics{}
				},
				ModelFactory: func(c CandidateConfig) (roleplay.Model, error) {
					return roleplay.ModelFunc(func(callCtx context.Context, instructions, prompt string) (string, error) {
						resp, err := provider.Complete(callCtx, StagingCompletionRequest{
							TaskFamily:  manifest.TaskFamily,
							CaseID:      fixture.ID,
							CandidateID: StableCandidateID(manifest.ID, c),
							Model:       c.Model,
							System:      instructions,
							Input:       prompt,
							Stream:      true,
						}, nil)
						timing.record(fixture.ID, resp.TTFTMs, resp.TotalMs, err != nil, isTimeoutErr(err))
						if err != nil {
							return "", err
						}
						return resp.Text, nil
					}), nil
				},
			}
			tr, err := runner.Run(ctx, cfg, fixture)
			t := timing.get(fixture.ID)
			if tr.SchemaVersion != "" {
				tr.AddEvent(TraceEvent{
					Kind:    "latency",
					Metrics: map[string]float64{"ttftMs": float64(t.ttftMs), "totalMs": float64(t.totalMs)},
				})
			}
			if err != nil {
				return tr, err
			}
			if opts.RoleplayMetricsHook == nil {
				rc, decErr := DecodeRoleplayCase(fixture)
				if decErr != nil {
					tr.SetError("blind_judge_failed", decErr.Error())
					return tr, fmt.Errorf("roleplay blind judge: %w", decErr)
				}
				scored, judgeErr := evaluateRoleplayBlindJudge(ctx, provider, cfg.Model, rc, capturedResult, roleDialogueV2, opts.roleJudgeScores)
				if judgeErr != nil {
					tr.SetError("blind_judge_failed", judgeErr.Error())
					return tr, fmt.Errorf("roleplay blind judge: %w", judgeErr)
				}
				tr.Metrics = scored
				eventMetrics := map[string]float64{
					MetricVoice:                scored.Voice,
					MetricEmotion:              scored.Emotion,
					MetricEmpathy:              scored.Empathy,
					MetricCharacterConsistency: scored.CharacterConsistency,
				}
				if roleDialogueV2 {
					eventMetrics[MetricLiveliness] = scored.Liveliness
				}
				tr.AddEvent(TraceEvent{
					Kind:    "metrics",
					Metrics: eventMetrics,
				})
			}
			return tr, nil
		}), nil

	case "story-qa":
		return CandidateRunnerFunc(func(ctx context.Context, cfg CandidateConfig, fixture Fixture) (Trace, error) {
			runner := StoryCandidateRunner{
				ManifestID:   manifest.ID,
				DefaultModel: cfg.Model,
				MetricsHook:  opts.StoryMetricsHook,
				ModelFactory: func(c CandidateConfig) (exploration.StreamModel, error) {
					return stagingStreamFunc(func(callCtx context.Context, prompt, input string, yield func(string) error) error {
						resp, err := provider.Complete(callCtx, StagingCompletionRequest{
							TaskFamily:  manifest.TaskFamily,
							CaseID:      fixture.ID,
							CandidateID: StableCandidateID(manifest.ID, c),
							Model:       c.Model,
							System:      prompt,
							Input:       input,
							Stream:      true,
						}, yield)
						timing.record(fixture.ID, resp.TTFTMs, resp.TotalMs, err != nil, isTimeoutErr(err))
						return err
					}), nil
				},
			}
			tr, err := runner.Run(ctx, cfg, fixture)
			t := timing.get(fixture.ID)
			if tr.SchemaVersion != "" {
				tr.AddEvent(TraceEvent{
					Kind:    "latency",
					Metrics: map[string]float64{"ttftMs": float64(t.ttftMs), "totalMs": float64(t.totalMs)},
				})
			}
			return tr, err
		}), nil

	default:
		return nil, fmt.Errorf("staging eval: unsupported taskFamily %q", manifest.TaskFamily)
	}
}

type stagingStreamFunc func(context.Context, string, string, func(string) error) error

func (f stagingStreamFunc) Stream(ctx context.Context, prompt, input string, yield func(string) error) error {
	return f(ctx, prompt, input, yield)
}

func summarizeStagingSide(side string, eval Evaluation, timing *timingRecorder, dims []string, weights map[string]float64) (StagingSideSummary, []TraceCaseDigest) {
	var ttftSamples []int64
	var totalSamples []int64
	timeouts := 0
	traces := make([]Trace, 0, len(eval.Cases))
	digests := make([]TraceCaseDigest, 0, len(eval.Cases))

	for _, cr := range eval.Cases {
		t := timing.get(cr.FixtureID)
		if t.timeout || strings.Contains(strings.ToLower(cr.Error), "deadline exceeded") || strings.Contains(strings.ToLower(cr.Error), "timeout") {
			timeouts++
		}
		if len(t.requests) > 0 {
			for _, req := range t.requests {
				if req.ttftMs > 0 || (!req.failed && req.totalMs >= 0) {
					ttftSamples = append(ttftSamples, req.ttftMs)
				}
				if req.totalMs > 0 || !req.failed {
					totalSamples = append(totalSamples, req.totalMs)
				}
			}
		} else if cr.Error == "" {
			ttftSamples = append(ttftSamples, t.ttftMs)
			totalSamples = append(totalSamples, t.totalMs)
		}
		traces = append(traces, cr.Trace)
		seenKinds := map[string]bool{}
		var kinds []string
		for _, ev := range cr.Trace.Events {
			if ev.Kind != "" && !seenKinds[ev.Kind] {
				seenKinds[ev.Kind] = true
				kinds = append(kinds, ev.Kind)
			}
		}
		digests = append(digests, TraceCaseDigest{
			Side:        side,
			FixtureID:   cr.FixtureID,
			Holdout:     cr.Holdout,
			RunID:       cr.Trace.RunID,
			FixtureHash: cr.Trace.FixtureHash,
			EventCount:  len(cr.Trace.Events),
			EventKinds:  kinds,
			TTFTMs:      t.ttftMs,
			TotalMs:     t.totalMs,
			Metrics:     ExtractTraceMetrics(cr.Trace),
			Error:       redactText(cr.Error),
		})
	}

	values, _ := AggregateTraceMetrics(traces)
	errorRate := 0.0
	timeoutRate := 0.0
	if eval.Summary.Total > 0 {
		errorRate = roundScore(float64(eval.Summary.Errors) / float64(eval.Summary.Total))
		timeoutRate = roundScore(float64(timeouts) / float64(eval.Summary.Total))
	}
	evalCand := EvaluatedCandidate{
		CandidateID: eval.CandidateID,
		Evaluation:  eval,
		Metrics:     MetricSummary{Values: values},
	}
	ranks := RankCandidates([]EvaluatedCandidate{evalCand}, dims, weights)
	composite := 0.0
	if len(ranks) == 1 {
		composite = ranks[0].CompositeScore
	}

	return StagingSideSummary{
		CandidateID:   eval.CandidateID,
		Total:         eval.Summary.Total,
		Completed:     eval.Summary.Completed,
		Errors:        eval.Summary.Errors,
		Timeouts:      timeouts,
		HoldoutTotal:  eval.Summary.HoldoutTotal,
		HoldoutErrors: eval.Summary.HoldoutErrors,
		ErrorRate:     errorRate,
		TimeoutRate:   timeoutRate,
		Metrics:       values,
		Composite:     composite,
		Latency: StagingSideLatency{
			TTFT:  computeLatencyStats(ttftSamples),
			Total: computeLatencyStats(totalSamples),
		},
	}, digests
}

func buildPairwiseSummary(
	baseEval, candEval Evaluation,
	baseTiming, candTiming *timingRecorder,
	dims []string,
	weights map[string]float64,
	baseSide, candSide StagingSideSummary,
) PairwiseSummary {
	candByID := make(map[string]CaseResult, len(candEval.Cases))
	for _, cr := range candEval.Cases {
		candByID[cr.FixtureID] = cr
	}

	metricDelta := make(map[string]float64)
	for _, dim := range normalizeDimensions(dims) {
		bv, bok := baseSide.Metrics[dim]
		cv, cok := candSide.Metrics[dim]
		if bok || cok {
			metricDelta[dim] = roundScore(cv - bv)
		}
	}

	out := PairwiseSummary{
		CompositeDelta:      roundScore(candSide.Composite - baseSide.Composite),
		MetricDelta:         metricDelta,
		TTFTDeltaMs:         roundScore(candSide.Latency.TTFT.AvgMs - baseSide.Latency.TTFT.AvgMs),
		TotalLatencyDeltaMs: roundScore(candSide.Latency.Total.AvgMs - baseSide.Latency.Total.AvgMs),
		ErrorRateDelta:      roundScore(candSide.ErrorRate - baseSide.ErrorRate),
		TimeoutRateDelta:    roundScore(candSide.TimeoutRate - baseSide.TimeoutRate),
	}

	for _, bc := range baseEval.Cases {
		cc, ok := candByID[bc.FixtureID]
		if !ok {
			continue
		}
		bVals := ExtractTraceMetrics(bc.Trace)
		cVals := ExtractTraceMetrics(cc.Trace)
		bEvalSingle := EvaluatedCandidate{
			CandidateID: "baseline",
			IsBaseline:  true,
			Evaluation:  Evaluation{Summary: EvaluationSummary{Total: 1, Completed: boolToInt(bc.Error == ""), Errors: boolToInt(bc.Error != "")}},
			Metrics:     MetricSummary{Values: bVals},
		}
		cEvalSingle := EvaluatedCandidate{
			CandidateID: "candidate",
			IsBaseline:  false,
			Evaluation:  Evaluation{Summary: EvaluationSummary{Total: 1, Completed: boolToInt(cc.Error == ""), Errors: boolToInt(cc.Error != "")}},
			Metrics:     MetricSummary{Values: cVals},
		}
		ranks := RankCandidates([]EvaluatedCandidate{bEvalSingle, cEvalSingle}, dims, weights)
		var bScore, cScore float64
		for _, r := range ranks {
			if r.CandidateID == "baseline" {
				bScore = r.CompositeScore
			} else {
				cScore = r.CompositeScore
			}
		}
		winner := "tie"
		if bc.Error != "" && cc.Error == "" {
			winner = "candidate"
		} else if bc.Error == "" && cc.Error != "" {
			winner = "baseline"
		} else if scoreUnits(cScore) > scoreUnits(bScore) {
			winner = "candidate"
		} else if scoreUnits(bScore) > scoreUnits(cScore) {
			winner = "baseline"
		}
		switch winner {
		case "candidate":
			out.CasesImproved++
		case "baseline":
			out.CasesRegressed++
		default:
			out.CasesTied++
		}
		perDim := make(map[string]float64)
		for _, dim := range normalizeDimensions(dims) {
			bv, bok := bVals[dim]
			cv, cok := cVals[dim]
			if bok || cok {
				perDim[dim] = roundScore(cv - bv)
			}
		}
		bt := baseTiming.get(bc.FixtureID)
		ct := candTiming.get(cc.FixtureID)
		out.Cases = append(out.Cases, PairwiseCaseDelta{
			FixtureID:          bc.FixtureID,
			Holdout:            bc.Holdout,
			Winner:             winner,
			BaselineError:      redactText(bc.Error),
			CandidateError:     redactText(cc.Error),
			BaselineComposite:  bScore,
			CandidateComposite: cScore,
			CompositeDelta:     roundScore(cScore - bScore),
			MetricDelta:        perDim,
			BaselineTTFTMs:     bt.ttftMs,
			CandidateTTFTMs:    ct.ttftMs,
			BaselineTotalMs:    bt.totalMs,
			CandidateTotalMs:   ct.totalMs,
		})
	}

	switch {
	case candSide.Errors < baseSide.Errors:
		out.Winner = "candidate"
	case candSide.Errors > baseSide.Errors:
		out.Winner = "baseline"
	case scoreUnits(candSide.Composite) > scoreUnits(baseSide.Composite):
		out.Winner = "candidate"
	case scoreUnits(candSide.Composite) < scoreUnits(baseSide.Composite):
		out.Winner = "baseline"
	default:
		out.Winner = "tie"
	}
	return out
}

func stableStagingRunID(manifestHash, fixtureSetID, trainingHash, baselineCandidateID, selectedCandidateID string) string {
	raw, _ := json.Marshal(struct {
		ManifestHash        string `json:"manifestHash"`
		FixtureSetID        string `json:"fixtureSetId"`
		TrainingHash        string `json:"trainingHash"`
		BaselineCandidateID string `json:"baselineCandidateId"`
		SelectedCandidateID string `json:"selectedCandidateId"`
	}{
		ManifestHash:        manifestHash,
		FixtureSetID:        fixtureSetID,
		TrainingHash:        trainingHash,
		BaselineCandidateID: baselineCandidateID,
		SelectedCandidateID: selectedCandidateID,
	})
	sum := sha256.Sum256(raw)
	return "srun-" + hex.EncodeToString(sum[:8])
}

func isTimeoutErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "timeout") || strings.Contains(lower, "deadline exceeded")
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

const roleplayBlindJudgeSystemPrompt = `You are a strict, blind literary roleplay evaluator.
You will receive ONLY a fixed scene/persona, optional prior dialogue context, user turns, and the character's actual replies. You do not know which model or prompt configuration produced the replies.

Score the character's actual replies on four dimensions, each as a finite number in [0, 1]:
- voice: Authenticity, cadence, and literary liveliness of the character's voice. Penalize stiff, robotic, generic assistant phrasing or template cliches.
- emotion: Nuanced, grounded emotional resonance and alignment between mood, cue, and spoken line.
- empathy: Lively, attentive empathy (灵动共情) that truly catches the user's feeling and leaves natural breathing room. Penalize lecturing, perfunctory comfort, or pushy/interrogative follow-up questioning (不逼迫反问).
- characterConsistency: Faithful adherence to persona, perspective, setting, and scene boundaries without breaking character or contradicting established facts.

Return ONLY a single valid JSON object with exact keys and finite numeric values in [0, 1], with no markdown or commentary:
{"voice":0.0,"emotion":0.0,"empathy":0.0,"characterConsistency":0.0}`

const roleplayBlindJudgeV2SystemPrompt = `You are a strict, blind literary roleplay evaluator.
You will receive ONLY a fixed scene/persona, optional prior dialogue context, user turns, and the character's actual full-round replies. You do not know which model or prompt configuration produced the replies.

Score the character's actual replies across the full conversation on five dimensions, each as a finite number in [0, 1]:
- voice: Authenticity, cadence, and literary texture of the character's voice. Penalize stiff, robotic, generic assistant phrasing or template cliches.
- emotion: Nuanced, grounded emotional resonance and alignment between mood, cue, and spoken line across turns.
- empathy: Attentive, grounded empathy. Judge whether the user's confiding or distress is specifically seen and acknowledged, and whether the user's refusal of advice or personal boundary is genuinely respected without lecturing, perfunctory comfort, or pushy interrogation.
- characterConsistency: Faithful adherence to persona, historical/era context, and knowledge boundaries. Penalize breaking character, anachronistic modern framing, or claiming facts outside what the character knows.
- liveliness: Natural conversational liveliness. Reward specific, natural follow-on responses, organic self-correction/rephrasing, or picking up and calling back to earlier details, jokes, or motifs. Penalize repetitive stage actions/cues and rigid, formulaic turn beats. Do NOT require or force ending with a follow-up question.

Return ONLY a single valid JSON object with exact keys and finite numeric values in [0, 1], with no markdown or commentary:
{"voice":0.0,"emotion":0.0,"empathy":0.0,"characterConsistency":0.0,"liveliness":0.0}`

type blindJudgeTurn struct {
	User   string `json:"user"`
	Answer string `json:"answer"`
	Mood   string `json:"mood,omitempty"`
	Cue    string `json:"cue,omitempty"`
}

type blindJudgePayload struct {
	Scene   roleplay.Scene   `json:"scene"`
	History []blindJudgeTurn `json:"history,omitempty"`
	Turns   []blindJudgeTurn `json:"turns"`
}

func evaluateRoleplayBlindJudge(
	ctx context.Context,
	provider StagingProvider,
	model string,
	rc RoleplayCase,
	res RoleplayResult,
	withLiveliness bool,
	scoresByInput map[roleJudgeKey]QualityMetrics,
) (QualityMetrics, error) {
	if provider == nil {
		return QualityMetrics{}, errors.New("blind judge: provider is required")
	}
	if len(res.Turns) <= len(rc.History) {
		return QualityMetrics{}, errors.New("blind judge: no generated roleplay turns to evaluate")
	}

	history := make([]blindJudgeTurn, 0, len(rc.History))
	for _, h := range rc.History {
		history = append(history, blindJudgeTurn{
			User:   h.Text,
			Answer: h.Answer,
			Mood:   string(h.Mood),
			Cue:    h.Cue,
		})
	}
	generated := res.Turns[len(rc.History):]
	if len(rc.Questions) > 0 && len(generated) != len(rc.Questions) {
		return QualityMetrics{}, fmt.Errorf("blind judge: expected %d generated turns, got %d", len(rc.Questions), len(generated))
	}
	turns := make([]blindJudgeTurn, 0, len(generated))
	for i, t := range generated {
		userText := t.Text
		if strings.TrimSpace(userText) == "" && i < len(rc.Questions) {
			userText = rc.Questions[i]
		}
		if strings.TrimSpace(t.Answer) == "" {
			return QualityMetrics{}, fmt.Errorf("blind judge: generated turn %d has empty answer", i)
		}
		turns = append(turns, blindJudgeTurn{
			User:   userText,
			Answer: t.Answer,
			Mood:   string(t.Mood),
			Cue:    t.Cue,
		})
	}

	payloadRaw, err := json.Marshal(blindJudgePayload{
		Scene:   rc.Scene,
		History: history,
		Turns:   turns,
	})
	if err != nil {
		return QualityMetrics{}, fmt.Errorf("blind judge: marshal payload: %w", err)
	}

	// The same scene, history and generated turns cannot earn a win from
	// independent judge noise. Never reuse scores across fixtures or runs.
	var key roleJudgeKey
	if scoresByInput != nil {
		key = roleJudgeKey{rc.ID, RequestFingerprint(payloadRaw)}
		if scores, ok := scoresByInput[key]; ok {
			return scores, nil
		}
	}

	systemPrompt := roleplayBlindJudgeSystemPrompt
	if withLiveliness {
		systemPrompt = roleplayBlindJudgeV2SystemPrompt
	}

	resp, err := provider.Complete(ctx, StagingCompletionRequest{
		TaskFamily:  "role-dialogue-blind-judge",
		CaseID:      rc.ID,
		CandidateID: "",
		Model:       model,
		System:      systemPrompt,
		Input:       string(payloadRaw),
		Stream:      false,
	}, nil)
	if err != nil {
		return QualityMetrics{}, fmt.Errorf("blind judge: provider error: %w", err)
	}
	if withLiveliness {
		scores, err := parseBlindRoleplayV2Scores(resp.Text)
		if err == nil && scoresByInput != nil {
			scoresByInput[key] = scores
		}
		return scores, err
	}
	return parseBlindRoleplayScores(resp.Text)
}

func extractBlindScoreJSON(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("blind judge: empty response")
	}
	if strings.HasPrefix(trimmed, "```") {
		if idx := strings.Index(trimmed, "\n"); idx >= 0 {
			trimmed = trimmed[idx+1:]
		}
		if end := strings.LastIndex(trimmed, "```"); end >= 0 {
			trimmed = trimmed[:end]
		}
		trimmed = strings.TrimSpace(trimmed)
	}
	if start := strings.Index(trimmed, "{"); start >= 0 {
		if end := strings.LastIndex(trimmed, "}"); end > start {
			trimmed = trimmed[start : end+1]
		}
	}
	return trimmed, nil
}

func validateBlindScoreRange(name string, v float64) error {
	if !isFinite(v) || v < 0 || v > 1 {
		return fmt.Errorf("blind judge: metric %s must be finite in [0,1], got %v", name, v)
	}
	return nil
}

func parseBlindRoleplayScores(raw string) (QualityMetrics, error) {
	trimmed, err := extractBlindScoreJSON(raw)
	if err != nil {
		return QualityMetrics{}, err
	}

	var parsed struct {
		Voice                *float64 `json:"voice"`
		Emotion              *float64 `json:"emotion"`
		Empathy              *float64 `json:"empathy"`
		CharacterConsistency *float64 `json:"characterConsistency"`
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&parsed); err != nil {
		return QualityMetrics{}, fmt.Errorf("blind judge: invalid JSON scores: %w", err)
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return QualityMetrics{}, errors.New("blind judge: trailing data after JSON scores")
	}
	if parsed.Voice == nil || parsed.Emotion == nil || parsed.Empathy == nil || parsed.CharacterConsistency == nil {
		return QualityMetrics{}, errors.New("blind judge: all four metrics (voice, emotion, empathy, characterConsistency) are required")
	}
	for _, item := range []struct {
		name string
		val  float64
	}{
		{MetricVoice, *parsed.Voice},
		{MetricEmotion, *parsed.Emotion},
		{MetricEmpathy, *parsed.Empathy},
		{MetricCharacterConsistency, *parsed.CharacterConsistency},
	} {
		if err := validateBlindScoreRange(item.name, item.val); err != nil {
			return QualityMetrics{}, err
		}
	}
	return QualityMetrics{
		Voice:                roundScore(*parsed.Voice),
		Emotion:              roundScore(*parsed.Emotion),
		Empathy:              roundScore(*parsed.Empathy),
		CharacterConsistency: roundScore(*parsed.CharacterConsistency),
	}, nil
}

func parseBlindRoleplayV2Scores(raw string) (QualityMetrics, error) {
	trimmed, err := extractBlindScoreJSON(raw)
	if err != nil {
		return QualityMetrics{}, err
	}

	var parsed struct {
		Voice                *float64 `json:"voice"`
		Emotion              *float64 `json:"emotion"`
		Empathy              *float64 `json:"empathy"`
		CharacterConsistency *float64 `json:"characterConsistency"`
		Liveliness           *float64 `json:"liveliness"`
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&parsed); err != nil {
		return QualityMetrics{}, fmt.Errorf("blind judge: invalid JSON scores: %w", err)
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return QualityMetrics{}, errors.New("blind judge: trailing data after JSON scores")
	}
	if parsed.Voice == nil || parsed.Emotion == nil || parsed.Empathy == nil || parsed.CharacterConsistency == nil || parsed.Liveliness == nil {
		return QualityMetrics{}, errors.New("blind judge: all five metrics (voice, emotion, empathy, characterConsistency, liveliness) are required")
	}
	for _, item := range []struct {
		name string
		val  float64
	}{
		{MetricVoice, *parsed.Voice},
		{MetricEmotion, *parsed.Emotion},
		{MetricEmpathy, *parsed.Empathy},
		{MetricCharacterConsistency, *parsed.CharacterConsistency},
		{MetricLiveliness, *parsed.Liveliness},
	} {
		if err := validateBlindScoreRange(item.name, item.val); err != nil {
			return QualityMetrics{}, err
		}
	}
	return QualityMetrics{
		Voice:                roundScore(*parsed.Voice),
		Emotion:              roundScore(*parsed.Emotion),
		Empathy:              roundScore(*parsed.Empathy),
		CharacterConsistency: roundScore(*parsed.CharacterConsistency),
		Liveliness:           roundScore(*parsed.Liveliness),
	}, nil
}
