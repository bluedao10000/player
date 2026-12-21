package harness

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

const ArtifactSchemaVersion = "folio-harness-artifact/v1"

// LatencyStats summarizes measured latency in milliseconds.
type LatencyStats struct {
	Samples int     `json:"samples"`
	AvgMs   float64 `json:"avgMs"`
	P50Ms   float64 `json:"p50Ms"`
	P95Ms   float64 `json:"p95Ms"`
	MaxMs   int64   `json:"maxMs"`
}

// StagingSideLatency holds TTFT and total latency stats for one evaluated side.
type StagingSideLatency struct {
	TTFT  LatencyStats `json:"ttft"`
	Total LatencyStats `json:"total"`
}

// StagingSideSummary summarizes execution health, holdout status, metrics, and
// latency for either baseline or candidate during staging evaluation.
type StagingSideSummary struct {
	CandidateID   string             `json:"candidateId"`
	Total         int                `json:"total"`
	Completed     int                `json:"completed"`
	Errors        int                `json:"errors"`
	Timeouts      int                `json:"timeouts"`
	HoldoutTotal  int                `json:"holdoutTotal"`
	HoldoutErrors int                `json:"holdoutErrors"`
	ErrorRate     float64            `json:"errorRate"`
	TimeoutRate   float64            `json:"timeoutRate"`
	Metrics       map[string]float64 `json:"metrics,omitempty"`
	Composite     float64            `json:"compositeScore"`
	Latency       StagingSideLatency `json:"latency"`
}

// PairwiseCaseDelta records a single fixture's baseline vs candidate outcome.
type PairwiseCaseDelta struct {
	FixtureID          string             `json:"fixtureId"`
	Holdout            bool               `json:"holdout"`
	Winner             string             `json:"winner"` // "candidate", "baseline", "tie"
	BaselineError      string             `json:"baselineError,omitempty"`
	CandidateError     string             `json:"candidateError,omitempty"`
	BaselineComposite  float64            `json:"baselineComposite"`
	CandidateComposite float64            `json:"candidateComposite"`
	CompositeDelta     float64            `json:"compositeDelta"`
	MetricDelta        map[string]float64 `json:"metricDelta,omitempty"`
	BaselineTTFTMs     int64              `json:"baselineTtftMs"`
	CandidateTTFTMs    int64              `json:"candidateTtftMs"`
	BaselineTotalMs    int64              `json:"baselineTotalMs"`
	CandidateTotalMs   int64              `json:"candidateTotalMs"`
}

// PairwiseSummary captures baseline vs selected candidate comparison results.
type PairwiseSummary struct {
	Winner              string              `json:"winner"` // "candidate", "baseline", "tie"
	CompositeDelta      float64             `json:"compositeDelta"`
	MetricDelta         map[string]float64  `json:"metricDelta,omitempty"`
	TTFTDeltaMs         float64             `json:"ttftDeltaMs"`
	TotalLatencyDeltaMs float64             `json:"totalLatencyDeltaMs"`
	ErrorRateDelta      float64             `json:"errorRateDelta"`
	TimeoutRateDelta    float64             `json:"timeoutRateDelta"`
	CasesImproved       int                 `json:"casesImproved"`
	CasesRegressed      int                 `json:"casesRegressed"`
	CasesTied           int                 `json:"casesTied"`
	Cases               []PairwiseCaseDelta `json:"cases,omitempty"`
}

// ArtifactMetricsSummary provides top-level baseline, candidate, and delta
// quality metrics for Ops dashboards.
type ArtifactMetricsSummary struct {
	Baseline       map[string]float64 `json:"baseline,omitempty"`
	Candidate      map[string]float64 `json:"candidate,omitempty"`
	Delta          map[string]float64 `json:"delta,omitempty"`
	BaselineScore  float64            `json:"baselineComposite"`
	CandidateScore float64            `json:"candidateComposite"`
	CompositeDelta float64            `json:"compositeDelta"`
}

// ArtifactLatencySummary provides top-level latency metrics for Ops dashboards.
type ArtifactLatencySummary struct {
	Baseline  StagingSideLatency `json:"baseline"`
	Candidate StagingSideLatency `json:"candidate"`
}

// TraceCaseDigest is a compact, redacted trace summary for one fixture run.
type TraceCaseDigest struct {
	Side        string             `json:"side"` // "baseline" | "candidate"
	FixtureID   string             `json:"fixtureId"`
	Holdout     bool               `json:"holdout"`
	RunID       string             `json:"runId"`
	FixtureHash string             `json:"fixtureHash"`
	EventCount  int                `json:"eventCount"`
	EventKinds  []string           `json:"eventKinds,omitempty"`
	TTFTMs      int64              `json:"ttftMs"`
	TotalMs     int64              `json:"totalMs"`
	Metrics     map[string]float64 `json:"metrics,omitempty"`
	Error       string             `json:"error,omitempty"`
}

// Evolution stop reason constants matching the exact artifact JSON protocol.
const (
	EvolutionStopPassed     = "passed"
	EvolutionStopBudget     = "budget"
	EvolutionStopDuplicate  = "duplicate"
	EvolutionStopTechnical  = "technical"
	EvolutionStopValidation = "validation"
	EvolutionStopPlateau    = "plateau"
)

// EvolutionRoundSummary records one training-only evolution round in
// traceSummary.evolution.
type EvolutionRoundSummary struct {
	Round             int                `json:"round"`
	CandidateID       string             `json:"candidateId"`
	ParentCandidateID string             `json:"parentCandidateId,omitempty"`
	Focus             string             `json:"focus"`
	Delta             map[string]float64 `json:"delta"`
	Blockers          []string           `json:"blockers,omitempty"`
}

// EvolutionSummary records the bounded closed-loop evolution outcome in
// traceSummary.evolution.
type EvolutionSummary struct {
	MaxRounds  int                     `json:"maxRounds"`
	StopReason string                  `json:"stopReason"`
	Rounds     []EvolutionRoundSummary `json:"rounds"`
}

// ArtifactTraceSummary aggregates redacted trace digests across the run.
type ArtifactTraceSummary struct {
	TraceSchemaVersion string            `json:"traceSchemaVersion"`
	TotalTraces        int               `json:"totalTraces"`
	ErrorTraces        int               `json:"errorTraces"`
	HoldoutTraces      int               `json:"holdoutTraces"`
	Cases              []TraceCaseDigest `json:"cases,omitempty"`
	Evolution          *EvolutionSummary `json:"evolution,omitempty"`
}

// EvalArtifact is the immutable, content-addressed JSON output of a staging
// evaluation run consumed by folio-ops and release/canary automation.
type EvalArtifact struct {
	SchemaVersion       string                 `json:"schemaVersion"`
	RunID               string                 `json:"runId"`
	CreatedAt           string                 `json:"createdAt"`
	TaskFamily          string                 `json:"taskFamily"`
	Source              string                 `json:"source"`
	ManifestID          string                 `json:"manifestId"`
	ManifestHash        string                 `json:"manifestHash"`
	FixtureSetID        string                 `json:"fixtureSetId"`
	TrainingHash        string                 `json:"trainingHash"`
	SelectedCandidateID string                 `json:"selectedCandidateId"`
	BaselineCandidateID string                 `json:"baselineCandidateId"`
	CandidateConfig     CandidateConfig        `json:"candidateConfig"`
	QualityGate         QualityGateResult      `json:"qualityGate"`
	StagingStatus       string                 `json:"stagingStatus"`
	StagingReasons      []string               `json:"stagingReasons,omitempty"`
	BaselineSummary     StagingSideSummary     `json:"baselineSummary"`
	CandidateSummary    StagingSideSummary     `json:"candidateSummary"`
	Pairwise            PairwiseSummary        `json:"pairwise"`
	Metrics             ArtifactMetricsSummary `json:"metrics"`
	Latency             ArtifactLatencySummary `json:"latency"`
	TraceSummary        ArtifactTraceSummary   `json:"traceSummary"`
	ArtifactSHA256      string                 `json:"artifactSha256"`
}

// CanonicalJSON marshals value as compact JSON with recursively sorted object
// keys and SetEscapeHTML(false), matching TypeScript canonicalJson() byte-for-byte.
func CanonicalJSON(v any) ([]byte, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var generic any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&generic); err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(generic); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

// ComputeSHA256 computes the canonical SHA-256 digest of an EvalArtifact with
// artifactSha256 cleared so Go and TypeScript verifiers compute identical hashes.
func (a EvalArtifact) ComputeSHA256() (string, error) {
	copy := redactArtifact(a)
	copy.ArtifactSHA256 = ""
	raw, err := json.Marshal(copy)
	if err != nil {
		return "", err
	}
	var obj map[string]any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&obj); err != nil {
		return "", err
	}
	delete(obj, "artifactSha256")
	canonical, err := CanonicalJSON(obj)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:]), nil
}

// FinalizeArtifact deep-redacts sensitive values, validates required fields,
// and stamps artifactSha256 so the resulting artifact is immutable and verifiable.
func FinalizeArtifact(a EvalArtifact) (EvalArtifact, error) {
	clean := redactArtifact(a)
	if clean.SchemaVersion == "" {
		clean.SchemaVersion = ArtifactSchemaVersion
	}
	clean.ArtifactSHA256 = ""
	hash, err := clean.ComputeSHA256()
	if err != nil {
		return EvalArtifact{}, err
	}
	clean.ArtifactSHA256 = hash
	if err := VerifyArtifact(clean); err != nil {
		return EvalArtifact{}, err
	}
	return clean, nil
}

// VerifyArtifact checks schema, required identity fields, gate statuses,
// candidate safety, and canonical artifactSha256 integrity.
func VerifyArtifact(a EvalArtifact) error {
	if a.SchemaVersion != ArtifactSchemaVersion {
		return fmt.Errorf("artifact: unsupported schemaVersion %q", a.SchemaVersion)
	}
	if a.TaskFamily != "role-dialogue" && a.TaskFamily != "story-qa" {
		return fmt.Errorf("artifact: unsupported taskFamily %q", a.TaskFamily)
	}
	for name, val := range map[string]string{
		"runId":               a.RunID,
		"createdAt":           a.CreatedAt,
		"source":              a.Source,
		"manifestId":          a.ManifestID,
		"manifestHash":        a.ManifestHash,
		"fixtureSetId":        a.FixtureSetID,
		"trainingHash":        a.TrainingHash,
		"selectedCandidateId": a.SelectedCandidateID,
		"baselineCandidateId": a.BaselineCandidateID,
		"artifactSha256":      a.ArtifactSHA256,
	} {
		if strings.TrimSpace(val) == "" {
			return fmt.Errorf("artifact: %s is required", name)
		}
	}
	if a.QualityGate.Status != "PASS" && a.QualityGate.Status != "FAIL" {
		return fmt.Errorf("artifact: invalid qualityGate.status %q", a.QualityGate.Status)
	}
	if a.StagingStatus != "PASS" && a.StagingStatus != "FAIL" {
		return fmt.Errorf("artifact: invalid stagingStatus %q", a.StagingStatus)
	}
	if err := ValidateCandidateConfig(a.CandidateConfig); err != nil {
		return fmt.Errorf("artifact: %w", err)
	}
	if a.TraceSummary.Evolution != nil {
		if err := verifyArtifactEvolution(a); err != nil {
			return err
		}
	} else if _, exists := a.QualityGate.Checks["evolutionPassed"]; exists {
		return errors.New("artifact: qualityGate.checks.evolutionPassed is forbidden when traceSummary.evolution is absent")
	}
	expected, err := a.ComputeSHA256()
	if err != nil {
		return err
	}
	if !strings.EqualFold(a.ArtifactSHA256, expected) {
		return errors.New("artifact: artifactSha256 mismatch")
	}
	return nil
}

// MarshalJSON guarantees deep-copy redaction on serialization without mutating
// the caller's EvalArtifact in memory.
func (a EvalArtifact) MarshalJSON() ([]byte, error) {
	type alias EvalArtifact
	return json.Marshal(alias(redactArtifact(a)))
}

func redactArtifact(a EvalArtifact) EvalArtifact {
	out := a
	out.RunID = redactText(a.RunID)
	out.CreatedAt = redactText(a.CreatedAt)
	out.TaskFamily = redactText(a.TaskFamily)
	out.Source = redactText(a.Source)
	out.ManifestID = redactText(a.ManifestID)
	out.ManifestHash = redactText(a.ManifestHash)
	out.FixtureSetID = redactText(a.FixtureSetID)
	out.TrainingHash = redactText(a.TrainingHash)
	out.SelectedCandidateID = redactText(a.SelectedCandidateID)
	out.BaselineCandidateID = redactText(a.BaselineCandidateID)
	out.CandidateConfig = redactCandidateConfig(a.CandidateConfig)
	out.QualityGate = QualityGateResult{
		Status:  redactText(a.QualityGate.Status),
		Reasons: redactStrings(a.QualityGate.Reasons),
	}
	if a.QualityGate.Checks != nil {
		out.QualityGate.Checks = make(map[string]bool, len(a.QualityGate.Checks))
		for k, v := range a.QualityGate.Checks {
			out.QualityGate.Checks[redactText(k)] = v
		}
	}
	out.StagingStatus = redactText(a.StagingStatus)
	out.StagingReasons = redactStrings(a.StagingReasons)
	out.BaselineSummary = redactStagingSideSummary(a.BaselineSummary)
	out.CandidateSummary = redactStagingSideSummary(a.CandidateSummary)
	out.Pairwise = redactPairwiseSummary(a.Pairwise)
	out.Metrics = ArtifactMetricsSummary{
		Baseline:       cloneFloatMap(a.Metrics.Baseline),
		Candidate:      cloneFloatMap(a.Metrics.Candidate),
		Delta:          cloneFloatMap(a.Metrics.Delta),
		BaselineScore:  a.Metrics.BaselineScore,
		CandidateScore: a.Metrics.CandidateScore,
		CompositeDelta: a.Metrics.CompositeDelta,
	}
	out.TraceSummary = ArtifactTraceSummary{
		TraceSchemaVersion: redactText(a.TraceSummary.TraceSchemaVersion),
		TotalTraces:        a.TraceSummary.TotalTraces,
		ErrorTraces:        a.TraceSummary.ErrorTraces,
		HoldoutTraces:      a.TraceSummary.HoldoutTraces,
	}
	if a.TraceSummary.Cases != nil {
		out.TraceSummary.Cases = make([]TraceCaseDigest, len(a.TraceSummary.Cases))
		for i, c := range a.TraceSummary.Cases {
			out.TraceSummary.Cases[i] = TraceCaseDigest{
				Side:        redactText(c.Side),
				FixtureID:   redactText(c.FixtureID),
				Holdout:     c.Holdout,
				RunID:       redactText(c.RunID),
				FixtureHash: redactText(c.FixtureHash),
				EventCount:  c.EventCount,
				EventKinds:  redactStrings(c.EventKinds),
				TTFTMs:      c.TTFTMs,
				TotalMs:     c.TotalMs,
				Metrics:     cloneFloatMap(c.Metrics),
				Error:       redactText(c.Error),
			}
		}
	}
	if a.TraceSummary.Evolution != nil {
		ev := a.TraceSummary.Evolution
		redactedEv := &EvolutionSummary{
			MaxRounds:  ev.MaxRounds,
			StopReason: redactText(ev.StopReason),
		}
		if ev.Rounds != nil {
			redactedEv.Rounds = make([]EvolutionRoundSummary, len(ev.Rounds))
			for i, r := range ev.Rounds {
				delta := cloneFloatMap(r.Delta)
				if delta == nil {
					delta = map[string]float64{}
				}
				redactedEv.Rounds[i] = EvolutionRoundSummary{
					Round:             r.Round,
					CandidateID:       redactText(r.CandidateID),
					ParentCandidateID: redactText(r.ParentCandidateID),
					Focus:             redactText(r.Focus),
					Delta:             delta,
					Blockers:          redactStrings(r.Blockers),
				}
			}
		}
		out.TraceSummary.Evolution = redactedEv
	}
	return out
}

func redactStagingSideSummary(s StagingSideSummary) StagingSideSummary {
	out := s
	out.CandidateID = redactText(s.CandidateID)
	out.Metrics = cloneFloatMap(s.Metrics)
	return out
}

func redactPairwiseSummary(p PairwiseSummary) PairwiseSummary {
	out := p
	out.Winner = redactText(p.Winner)
	out.MetricDelta = cloneFloatMap(p.MetricDelta)
	if p.Cases != nil {
		out.Cases = make([]PairwiseCaseDelta, len(p.Cases))
		for i, c := range p.Cases {
			out.Cases[i] = PairwiseCaseDelta{
				FixtureID:          redactText(c.FixtureID),
				Holdout:            c.Holdout,
				Winner:             redactText(c.Winner),
				BaselineError:      redactText(c.BaselineError),
				CandidateError:     redactText(c.CandidateError),
				BaselineComposite:  c.BaselineComposite,
				CandidateComposite: c.CandidateComposite,
				CompositeDelta:     c.CompositeDelta,
				MetricDelta:        cloneFloatMap(c.MetricDelta),
				BaselineTTFTMs:     c.BaselineTTFTMs,
				CandidateTTFTMs:    c.CandidateTTFTMs,
				BaselineTotalMs:    c.BaselineTotalMs,
				CandidateTotalMs:   c.CandidateTotalMs,
			}
		}
	}
	return out
}

func cloneFloatMap(in map[string]float64) map[string]float64 {
	if in == nil {
		return nil
	}
	out := make(map[string]float64, len(in))
	for k, v := range in {
		out[redactText(k)] = v
	}
	return out
}

func computeLatencyStats(samples []int64) LatencyStats {
	if len(samples) == 0 {
		return LatencyStats{}
	}
	sorted := make([]int64, len(samples))
	copy(sorted, samples)
	slices.Sort(sorted)
	var sum int64
	for _, v := range sorted {
		sum += v
	}
	return LatencyStats{
		Samples: len(sorted),
		AvgMs:   roundScore(float64(sum) / float64(len(sorted))),
		P50Ms:   float64(percentileInt64(sorted, 50)),
		P95Ms:   float64(percentileInt64(sorted, 95)),
		MaxMs:   sorted[len(sorted)-1],
	}
}

func percentileInt64(sorted []int64, pct int) int64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := (pct*len(sorted) + 99) / 100
	if idx < 1 {
		idx = 1
	}
	if idx > len(sorted) {
		idx = len(sorted)
	}
	return sorted[idx-1]
}
