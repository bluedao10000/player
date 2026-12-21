package harness

import (
	"math"
	"slices"
	"strings"
)

const (
	MetricVoice                = "voice"
	MetricEmotion              = "emotion"
	MetricEmpathy              = "empathy"
	MetricCharacterConsistency = "characterConsistency"
	MetricLiveliness           = "liveliness"
	MetricEvidence             = "evidence"
	MetricCitationSafety       = "citationSafety"

	RoleDialogueV2FixtureSetID = "role-dialogue-v2"
)

// AllMetricDimensions lists the canonical trace metric dimensions across role
// dialogue and story QA in deterministic order.
var AllMetricDimensions = []string{
	MetricVoice,
	MetricEmotion,
	MetricEmpathy,
	MetricCharacterConsistency,
	MetricLiveliness,
	MetricEvidence,
	MetricCitationSafety,
}

// DefaultMetricPriority defines deterministic tie-break priority when two
// candidates have identical completion, error count, composite score, and
// metric coverage. Safety and fidelity dimensions break ties before style.
var DefaultMetricPriority = []string{
	MetricCitationSafety,
	MetricEvidence,
	MetricCharacterConsistency,
	MetricEmpathy,
	MetricLiveliness,
	MetricVoice,
	MetricEmotion,
}

var (
	RoleDialogueMetrics   = []string{MetricVoice, MetricEmotion, MetricEmpathy, MetricCharacterConsistency}
	RoleDialogueV2Metrics = []string{MetricVoice, MetricEmotion, MetricEmpathy, MetricCharacterConsistency, MetricLiveliness}
	StoryQAMetrics        = []string{MetricEvidence, MetricCitationSafety}
)

// NormalizeMetricName maps canonical or snake_case metric names to the
// canonical trace metric key.
func NormalizeMetricName(name string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "voice":
		return MetricVoice, true
	case "emotion":
		return MetricEmotion, true
	case "empathy":
		return MetricEmpathy, true
	case "characterconsistency", "character_consistency":
		return MetricCharacterConsistency, true
	case "liveliness":
		return MetricLiveliness, true
	case "evidence":
		return MetricEvidence, true
	case "citationsafety", "citation_safety":
		return MetricCitationSafety, true
	default:
		return "", false
	}
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func isFiniteNonNegative(v float64) bool {
	return isFinite(v) && v >= 0
}

// ExtractTraceMetrics extracts observed metric dimensions from a unified trace.
// Event-level metric maps record explicit observations (including zero values),
// while positive TraceMetrics struct fields populate or override those values.
// Absent dimensions remain omitted so callers can distinguish missing metrics.
func ExtractTraceMetrics(tr Trace) map[string]float64 {
	out := make(map[string]float64)
	for _, ev := range tr.Events {
		for rawKey, val := range ev.Metrics {
			if !isFinite(val) {
				continue
			}
			if key, ok := NormalizeMetricName(rawKey); ok {
				out[key] = val
			}
		}
	}
	structValues := []struct {
		key string
		val float64
	}{
		{MetricVoice, tr.Metrics.Voice},
		{MetricEmotion, tr.Metrics.Emotion},
		{MetricEmpathy, tr.Metrics.Empathy},
		{MetricCharacterConsistency, tr.Metrics.CharacterConsistency},
		{MetricLiveliness, tr.Metrics.Liveliness},
		{MetricEvidence, tr.Metrics.Evidence},
		{MetricCitationSafety, tr.Metrics.CitationSafety},
	}
	for _, item := range structValues {
		if isFinite(item.val) && item.val > 0 {
			out[item.key] = item.val
		}
	}
	return out
}

// AggregateTraceMetrics averages observed metric dimensions across completed
// traces (ignoring traces carrying fatal errors) and projects them back into
// TraceMetrics for trace emission.
func AggregateTraceMetrics(traces []Trace) (map[string]float64, TraceMetrics) {
	sums := make(map[string]float64)
	counts := make(map[string]int)
	for _, tr := range traces {
		if tr.Error != nil {
			continue
		}
		observed := ExtractTraceMetrics(tr)
		for key, val := range observed {
			sums[key] += val
			counts[key]++
		}
	}
	values := make(map[string]float64, len(sums))
	for _, dim := range AllMetricDimensions {
		if n := counts[dim]; n > 0 {
			values[dim] = roundScore(sums[dim] / float64(n))
		}
	}
	return values, traceMetricsFromMap(values)
}

func traceMetricsFromMap(values map[string]float64) TraceMetrics {
	return TraceMetrics{
		Voice:                values[MetricVoice],
		Emotion:              values[MetricEmotion],
		Empathy:              values[MetricEmpathy],
		CharacterConsistency: values[MetricCharacterConsistency],
		Liveliness:           values[MetricLiveliness],
		Evidence:             values[MetricEvidence],
		CitationSafety:       values[MetricCitationSafety],
	}
}

// MetricSummary captures multi-dimensional trace metric values alongside
// explicit missing dimensions and composite score.
type MetricSummary struct {
	Values           map[string]float64 `json:"values,omitempty"`
	Missing          []string           `json:"missing,omitempty"`
	PresentCount     int                `json:"presentCount"`
	ActiveDimensions []string           `json:"activeDimensions,omitempty"`
	CompositeScore   float64            `json:"compositeScore"`
	TraceMetrics     TraceMetrics       `json:"traceMetrics"`
}

// EvaluatedCandidate represents a candidate evaluated exclusively on training
// fixtures.
type EvaluatedCandidate struct {
	Label       string          `json:"label"`
	Origin      string          `json:"origin"` // "baseline", "proposal", "compose"
	CandidateID string          `json:"candidateId"`
	IsBaseline  bool            `json:"isBaseline"`
	Config      CandidateConfig `json:"config"`
	Evaluation  Evaluation      `json:"evaluation"`
	Metrics     MetricSummary   `json:"metrics"`
}

// CandidateRank records the deterministic ranking projection for one candidate.
type CandidateRank struct {
	CandidateID    string             `json:"candidateId"`
	Label          string             `json:"label"`
	Origin         string             `json:"origin"`
	IsBaseline     bool               `json:"isBaseline"`
	Completed      int                `json:"completed"`
	Total          int                `json:"total"`
	Errors         int                `json:"errors"`
	CompletionRate float64            `json:"completionRate"`
	CompositeScore float64            `json:"compositeScore"`
	PresentCount   int                `json:"presentCount"`
	Values         map[string]float64 `json:"values,omitempty"`
	Missing        []string           `json:"missing,omitempty"`
}

func normalizeDimensions(dimensions []string) []string {
	if len(dimensions) == 0 {
		return append([]string(nil), AllMetricDimensions...)
	}
	seen := make(map[string]bool, len(dimensions))
	out := make([]string, 0, len(dimensions))
	for _, d := range dimensions {
		if canon, ok := NormalizeMetricName(d); ok && !seen[canon] {
			seen[canon] = true
			out = append(out, canon)
		}
	}
	if len(out) == 0 {
		return append([]string(nil), AllMetricDimensions...)
	}
	return out
}

func normalizeWeights(weights map[string]float64) map[string]float64 {
	out := make(map[string]float64, len(weights))
	for rawKey, w := range weights {
		if !isFiniteNonNegative(w) {
			continue
		}
		if key, ok := NormalizeMetricName(rawKey); ok {
			out[key] = w
		}
	}
	return out
}

func candidateMetricValues(c EvaluatedCandidate) map[string]float64 {
	if len(c.Metrics.Values) > 0 {
		out := make(map[string]float64, len(c.Metrics.Values))
		for rawKey, v := range c.Metrics.Values {
			if !isFinite(v) {
				continue
			}
			if key, ok := NormalizeMetricName(rawKey); ok {
				out[key] = v
			}
		}
		return out
	}
	traces := make([]Trace, 0, len(c.Evaluation.Cases))
	for _, cr := range c.Evaluation.Cases {
		if cr.Holdout {
			continue
		}
		traces = append(traces, cr.Trace)
	}
	values, _ := AggregateTraceMetrics(traces)
	return values
}

func priorityOrderFor(dimensions []string) []string {
	dims := normalizeDimensions(dimensions)
	allowed := make(map[string]bool, len(dims))
	for _, d := range dims {
		allowed[d] = true
	}
	out := make([]string, 0, len(dims))
	for _, d := range DefaultMetricPriority {
		if allowed[d] {
			out = append(out, d)
		}
	}
	return out
}

// RankCandidates orders evaluated candidates deterministically across the
// configured or canonical trace metric dimensions. Dimensions unobserved across
// the entire pool are ignored (not scored and omitted from Missing); active
// dimensions observed on at least one peer but absent on a candidate are
// tracked in Missing and score 0 on that dimension so dropping metrics cannot
// game selection.
func RankCandidates(candidates []EvaluatedCandidate, dimensions []string, weights map[string]float64) []CandidateRank {
	dims := normalizeDimensions(dimensions)
	normWeights := normalizeWeights(weights)
	priorityOrder := priorityOrderFor(dims)

	perCandidateValues := make([]map[string]float64, len(candidates))
	observedAny := make(map[string]bool, len(dims))
	for i, c := range candidates {
		vals := candidateMetricValues(c)
		perCandidateValues[i] = vals
		for _, d := range dims {
			if _, ok := vals[d]; ok {
				observedAny[d] = true
			}
		}
	}

	activeDims := make([]string, 0, len(dims))
	totalWeight := 0.0
	for _, d := range dims {
		if !observedAny[d] {
			continue
		}
		activeDims = append(activeDims, d)
		w := 1.0
		if customW, ok := normWeights[d]; ok {
			w = customW
		}
		totalWeight += w
	}

	ranks := make([]CandidateRank, len(candidates))
	for i, c := range candidates {
		vals := perCandidateValues[i]
		rankValues := make(map[string]float64, len(activeDims))
		var missing []string
		present := 0
		weightedSum := 0.0
		for _, d := range activeDims {
			w := 1.0
			if customW, ok := normWeights[d]; ok {
				w = customW
			}
			if v, ok := vals[d]; ok {
				rankValues[d] = roundScore(v)
				weightedSum += w * v
				present++
			} else {
				missing = append(missing, d)
			}
		}
		composite := 0.0
		if totalWeight > 0 {
			composite = roundScore(weightedSum / totalWeight)
		}
		total := c.Evaluation.Summary.Total
		completed := c.Evaluation.Summary.Completed
		errs := c.Evaluation.Summary.Errors
		completionRate := 1.0
		if total > 0 {
			completionRate = roundScore(float64(completed) / float64(total))
		} else if errs > 0 {
			completionRate = 0.0
		}
		ranks[i] = CandidateRank{
			CandidateID:    c.CandidateID,
			Label:          c.Label,
			Origin:         c.Origin,
			IsBaseline:     c.IsBaseline,
			Completed:      completed,
			Total:          total,
			Errors:         errs,
			CompletionRate: completionRate,
			CompositeScore: composite,
			PresentCount:   present,
			Values:         rankValues,
			Missing:        missing,
		}
	}

	slices.SortFunc(ranks, func(a, b CandidateRank) int {
		return CompareCandidateRanks(a, b, priorityOrder)
	})
	return ranks
}

// CompareCandidateRanks implements a strict total ordering between two
// candidates using quantized scores so sorting is transitive and invariant to
// input order. Returns -1 when a ranks ahead of b, +1 when b ranks ahead of a.
func CompareCandidateRanks(a, b CandidateRank, priorityOrder []string) int {
	if cmp := compareInt64Desc(scoreUnits(a.CompletionRate), scoreUnits(b.CompletionRate)); cmp != 0 {
		return cmp
	}
	if a.Errors != b.Errors {
		if a.Errors < b.Errors {
			return -1
		}
		return 1
	}
	if cmp := compareInt64Desc(scoreUnits(a.CompositeScore), scoreUnits(b.CompositeScore)); cmp != 0 {
		return cmp
	}
	if a.PresentCount != b.PresentCount {
		if a.PresentCount > b.PresentCount {
			return -1
		}
		return 1
	}
	for _, dim := range priorityOrder {
		av, aok := a.Values[dim]
		bv, bok := b.Values[dim]
		if aok != bok {
			if aok {
				return -1
			}
			return 1
		}
		if aok {
			if cmp := compareInt64Desc(scoreUnits(av), scoreUnits(bv)); cmp != 0 {
				return cmp
			}
		}
	}
	if a.IsBaseline != b.IsBaseline {
		if a.IsBaseline {
			return -1
		}
		return 1
	}
	if ao, bo := originPriority(a.Origin), originPriority(b.Origin); ao != bo {
		if ao < bo {
			return -1
		}
		return 1
	}
	if a.CandidateID != b.CandidateID {
		if a.CandidateID < b.CandidateID {
			return -1
		}
		return 1
	}
	if a.Label < b.Label {
		return -1
	}
	if a.Label > b.Label {
		return 1
	}
	return 0
}

func originPriority(origin string) int {
	switch strings.ToLower(strings.TrimSpace(origin)) {
	case "baseline":
		return 0
	case "compose":
		return 1
	case "proposal":
		return 2
	default:
		return 3
	}
}

func scoreUnits(v float64) int64 {
	if !isFinite(v) {
		return 0
	}
	return int64(math.Round(v * 1e6))
}

func roundScore(v float64) float64 {
	if !isFinite(v) {
		return 0
	}
	return math.Round(v*1e6) / 1e6
}

func compareInt64Desc(a, b int64) int {
	if a > b {
		return -1
	}
	if a < b {
		return 1
	}
	return 0
}
