package harness

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
)

type RequestRecord struct {
	Prompt      string `json:"prompt,omitempty"`
	Input       string `json:"input,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}
type ModelReceipt struct {
	ID     string `json:"id,omitempty"`
	Model  string `json:"model,omitempty"`
	Status string `json:"status,omitempty"`
}
type ToolEvent struct {
	Name   string `json:"name,omitempty"`
	ID     string `json:"id,omitempty"`
	Status string `json:"status,omitempty"`
	Query  string `json:"query,omitempty"`
}
type ParserEvent struct {
	Status    string          `json:"status,omitempty"`
	Error     string          `json:"error,omitempty"`
	Bindings  []BindingRecord `json:"bindings,omitempty"`
	Citations []string        `json:"citations,omitempty"`
}
type BindingRecord struct {
	Paragraph int      `json:"paragraph"`
	CardIDs   []string `json:"cardIds"`
}
type VerifierEvent struct {
	Status string `json:"status,omitempty"`
	Reason string `json:"reason,omitempty"`
}
type ProposalEvent struct {
	ProposalID        string            `json:"proposalId,omitempty"`
	ComposeRunID      string            `json:"composeRunId,omitempty"`
	CandidateID       string            `json:"candidateId,omitempty"`
	ParentCandidateID string            `json:"parentCandidateId,omitempty"`
	Dimension         string            `json:"dimension,omitempty"`
	Round             int               `json:"round,omitempty"`
	Index             int               `json:"index,omitempty"`
	Model             string            `json:"model,omitempty"`
	Strategy          string            `json:"strategy,omitempty"`
	PromptVersion     string            `json:"promptVersion,omitempty"`
	Parameters        map[string]string `json:"parameters,omitempty"`
	Status            string            `json:"status,omitempty"`
	Rationale         string            `json:"rationale,omitempty"`
	Reason            string            `json:"reason,omitempty"`
	TokensUsed        int               `json:"tokensUsed,omitempty"`
}
type ComposeEvent struct {
	ComposeID         string            `json:"composeId,omitempty"`
	ComposeRunID      string            `json:"composeRunId,omitempty"`
	CandidateID       string            `json:"candidateId,omitempty"`
	SourceProposalIDs []string          `json:"sourceProposalIds,omitempty"`
	Round             int               `json:"round,omitempty"`
	Index             int               `json:"index,omitempty"`
	Model             string            `json:"model,omitempty"`
	Strategy          string            `json:"strategy,omitempty"`
	PromptVersion     string            `json:"promptVersion,omitempty"`
	Parameters        map[string]string `json:"parameters,omitempty"`
	Status            string            `json:"status,omitempty"`
	Rationale         string            `json:"rationale,omitempty"`
	Reason            string            `json:"reason,omitempty"`
	TokensUsed        int               `json:"tokensUsed,omitempty"`
}
type SelectionEvent struct {
	ComposeRunID        string             `json:"composeRunId,omitempty"`
	SelectedCandidateID string             `json:"selectedCandidateId,omitempty"`
	SelectedLabel       string             `json:"selectedLabel,omitempty"`
	BaselineCandidateID string             `json:"baselineCandidateId,omitempty"`
	Rationale           string             `json:"rationale,omitempty"`
	CandidateIDs        []string           `json:"candidateIds,omitempty"`
	Scores              map[string]float64 `json:"scores,omitempty"`
	Fallback            bool               `json:"fallback,omitempty"`
	FallbackReason      string             `json:"fallbackReason,omitempty"`
	TokensUsed          int                `json:"tokensUsed,omitempty"`
}
type BudgetEvent struct {
	ComposeRunID   string `json:"composeRunId,omitempty"`
	Phase          string `json:"phase,omitempty"`
	ProposalsUsed  int    `json:"proposalsUsed"`
	MaxProposals   int    `json:"maxProposals"`
	ComposesUsed   int    `json:"composesUsed"`
	MaxComposes    int    `json:"maxComposes"`
	TokensUsed     int    `json:"tokensUsed"`
	MaxTokens      int    `json:"maxTokens"`
	ElapsedMs      int64  `json:"elapsedMs"`
	TimeoutSeconds int    `json:"timeoutSeconds"`
	Exhausted      bool   `json:"exhausted,omitempty"`
	Reason         string `json:"reason,omitempty"`
}
type FallbackEvent struct {
	ComposeRunID    string `json:"composeRunId,omitempty"`
	Phase           string `json:"phase,omitempty"`
	FromCandidateID string `json:"fromCandidateId,omitempty"`
	ToCandidateID   string `json:"toCandidateId,omitempty"`
	Trigger         string `json:"trigger,omitempty"`
	Reason          string `json:"reason,omitempty"`
}
type TraceEvent struct {
	ID        string             `json:"id,omitempty"`
	Kind      string             `json:"kind"`
	At        time.Time          `json:"at"`
	Request   *RequestRecord     `json:"request,omitempty"`
	Model     *ModelReceipt      `json:"modelReceipt,omitempty"`
	Tool      *ToolEvent         `json:"tool,omitempty"`
	Parser    *ParserEvent       `json:"parser,omitempty"`
	Verifier  *VerifierEvent     `json:"verifier,omitempty"`
	Proposal  *ProposalEvent     `json:"proposal,omitempty"`
	Compose   *ComposeEvent      `json:"compose,omitempty"`
	Selection *SelectionEvent    `json:"selection,omitempty"`
	Budget    *BudgetEvent       `json:"budget,omitempty"`
	Fallback  *FallbackEvent     `json:"fallback,omitempty"`
	Output    string             `json:"output,omitempty"`
	Metrics   map[string]float64 `json:"metrics,omitempty"`
	Error     string             `json:"error,omitempty"`
}
type TraceMetrics struct {
	Voice                float64 `json:"voice,omitempty"`
	Emotion              float64 `json:"emotion,omitempty"`
	Empathy              float64 `json:"empathy,omitempty"`
	CharacterConsistency float64 `json:"characterConsistency,omitempty"`
	Liveliness           float64 `json:"liveliness,omitempty"`
	Evidence             float64 `json:"evidence,omitempty"`
	CitationSafety       float64 `json:"citationSafety,omitempty"`
}
type TraceError struct {
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}
type Trace struct {
	SchemaVersion      string       `json:"schemaVersion"`
	ManifestID         string       `json:"manifestId"`
	TaskID             string       `json:"taskId"`
	CandidateID        string       `json:"candidateId"`
	RunID              string       `json:"runId"`
	RequestFingerprint string       `json:"requestFingerprint"`
	FixtureHash        string       `json:"fixtureHash"`
	Events             []TraceEvent `json:"events"`
	FinalOutput        string       `json:"finalOutput,omitempty"`
	Metrics            TraceMetrics `json:"metrics"`
	Error              *TraceError  `json:"error,omitempty"`
}

func NewTrace(manifestID, taskID, candidateID, runID, fixtureHash string) Trace {
	return Trace{SchemaVersion: "folio-trace/v1", ManifestID: redactText(manifestID), TaskID: redactText(taskID), CandidateID: redactText(candidateID), RunID: redactText(runID), FixtureHash: redactText(fixtureHash), Events: []TraceEvent{}}
}
func (t Trace) Validate() error {
	for name, v := range map[string]string{"schemaVersion": t.SchemaVersion, "manifestId": t.ManifestID, "taskId": t.TaskID, "candidateId": t.CandidateID, "runId": t.RunID, "fixtureHash": t.FixtureHash} {
		if strings.TrimSpace(v) == "" {
			return errors.New("trace: " + name + " is required")
		}
	}
	if t.SchemaVersion != "folio-trace/v1" {
		return errors.New("trace: unsupported schemaVersion")
	}
	for _, ev := range t.Events {
		if strings.TrimSpace(ev.Kind) == "" {
			return errors.New("trace: event kind is required")
		}
		if ev.Proposal != nil && (strings.TrimSpace(ev.Proposal.ProposalID) == "" || strings.TrimSpace(ev.Proposal.ComposeRunID) == "") {
			return errors.New("trace: proposal event requires proposalId and composeRunId")
		}
		if ev.Compose != nil && (strings.TrimSpace(ev.Compose.ComposeID) == "" || strings.TrimSpace(ev.Compose.ComposeRunID) == "") {
			return errors.New("trace: compose event requires composeId and composeRunId")
		}
		if ev.Selection != nil && (strings.TrimSpace(ev.Selection.ComposeRunID) == "" || strings.TrimSpace(ev.Selection.SelectedCandidateID) == "") {
			return errors.New("trace: selection event requires composeRunId and selectedCandidateId")
		}
		if ev.Budget != nil && strings.TrimSpace(ev.Budget.ComposeRunID) == "" {
			return errors.New("trace: budget event requires composeRunId")
		}
		if ev.Fallback != nil && (strings.TrimSpace(ev.Fallback.ComposeRunID) == "" || strings.TrimSpace(ev.Fallback.ToCandidateID) == "") {
			return errors.New("trace: fallback event requires composeRunId and toCandidateId")
		}
	}
	return nil
}
func (t *Trace) AddEvent(event TraceEvent) {
	if event.At.IsZero() {
		event.At = time.Now().UTC()
	}
	t.Events = append(t.Events, sanitizeEvent(event))
}
func (t *Trace) SetFinalOutput(value string) { t.FinalOutput = redactText(value) }
func (t *Trace) SetError(code, message string) {
	t.Error = &TraceError{Code: redactText(code), Message: redactText(message)}
}
func (t Trace) MarshalJSON() ([]byte, error) {
	type alias Trace
	return json.Marshal(alias(CloneTrace(t)))
}

// CloneTrace returns a deep-copied, redacted snapshot of a trace so callers and
// concurrent marshalers cannot mutate shared event slices or leak secrets.
func CloneTrace(t Trace) Trace {
	copy := t
	copy.ManifestID, copy.TaskID, copy.CandidateID, copy.RunID = redactText(t.ManifestID), redactText(t.TaskID), redactText(t.CandidateID), redactText(t.RunID)
	copy.RequestFingerprint, copy.FixtureHash, copy.FinalOutput = redactText(t.RequestFingerprint), redactText(t.FixtureHash), redactText(t.FinalOutput)
	if t.Events != nil {
		copy.Events = make([]TraceEvent, len(t.Events))
		for i := range t.Events {
			copy.Events[i] = sanitizeEvent(t.Events[i])
		}
	}
	if t.Error != nil {
		e := *t.Error
		e.Code, e.Message = redactText(e.Code), redactText(e.Message)
		copy.Error = &e
	}
	return copy
}

func sanitizeEvent(event TraceEvent) TraceEvent {
	event.ID = redactText(event.ID)
	event.Kind, event.Output, event.Error = redactText(event.Kind), redactText(event.Output), redactText(event.Error)
	if event.Metrics != nil {
		m := make(map[string]float64, len(event.Metrics))
		for k, v := range event.Metrics {
			m[redactText(k)] = v
		}
		event.Metrics = m
	}
	if event.Request != nil {
		r := *event.Request
		r.Prompt, r.Input, r.Fingerprint = redactText(r.Prompt), redactText(r.Input), redactText(r.Fingerprint)
		event.Request = &r
	}
	if event.Model != nil {
		r := *event.Model
		r.ID, r.Model, r.Status = redactText(r.ID), redactText(r.Model), redactText(r.Status)
		event.Model = &r
	}
	if event.Tool != nil {
		r := *event.Tool
		r.Name, r.ID, r.Status, r.Query = redactText(r.Name), redactText(r.ID), redactText(r.Status), redactText(r.Query)
		event.Tool = &r
	}
	if event.Parser != nil {
		r := *event.Parser
		r.Status, r.Error = redactText(r.Status), redactText(r.Error)
		if r.Bindings != nil {
			bindings := make([]BindingRecord, len(r.Bindings))
			for i := range r.Bindings {
				bindings[i] = BindingRecord{
					Paragraph: r.Bindings[i].Paragraph,
					CardIDs:   redactStrings(r.Bindings[i].CardIDs),
				}
			}
			r.Bindings = bindings
		}
		r.Citations = redactStrings(r.Citations)
		event.Parser = &r
	}
	if event.Verifier != nil {
		r := *event.Verifier
		r.Status, r.Reason = redactText(r.Status), redactText(r.Reason)
		event.Verifier = &r
	}
	if event.Proposal != nil {
		r := *event.Proposal
		r.ProposalID = redactText(r.ProposalID)
		r.ComposeRunID = redactText(r.ComposeRunID)
		r.CandidateID = redactText(r.CandidateID)
		r.ParentCandidateID = redactText(r.ParentCandidateID)
		r.Dimension = redactText(r.Dimension)
		r.Model = redactText(r.Model)
		r.Strategy = redactText(r.Strategy)
		r.PromptVersion = redactText(r.PromptVersion)
		r.Parameters = redactStringMap(r.Parameters)
		r.Status = redactText(r.Status)
		r.Rationale = stripGraderVerdictText(r.Rationale)
		r.Reason = stripGraderVerdictText(r.Reason)
		event.Proposal = &r
	}
	if event.Compose != nil {
		r := *event.Compose
		r.ComposeID = redactText(r.ComposeID)
		r.ComposeRunID = redactText(r.ComposeRunID)
		r.CandidateID = redactText(r.CandidateID)
		r.SourceProposalIDs = redactStrings(r.SourceProposalIDs)
		r.Model = redactText(r.Model)
		r.Strategy = redactText(r.Strategy)
		r.PromptVersion = redactText(r.PromptVersion)
		r.Parameters = redactStringMap(r.Parameters)
		r.Status = redactText(r.Status)
		r.Rationale = stripGraderVerdictText(r.Rationale)
		r.Reason = stripGraderVerdictText(r.Reason)
		event.Compose = &r
	}
	if event.Selection != nil {
		r := *event.Selection
		r.ComposeRunID = redactText(r.ComposeRunID)
		r.SelectedCandidateID = redactText(r.SelectedCandidateID)
		r.SelectedLabel = redactText(r.SelectedLabel)
		r.BaselineCandidateID = redactText(r.BaselineCandidateID)
		r.Rationale = stripGraderVerdictText(r.Rationale)
		r.CandidateIDs = redactStrings(r.CandidateIDs)
		if r.Scores != nil {
			scores := make(map[string]float64, len(r.Scores))
			for k, v := range r.Scores {
				scores[redactText(k)] = v
			}
			r.Scores = scores
		}
		r.FallbackReason = stripGraderVerdictText(r.FallbackReason)
		event.Selection = &r
	}
	if event.Budget != nil {
		r := *event.Budget
		r.ComposeRunID = redactText(r.ComposeRunID)
		r.Phase = redactText(r.Phase)
		r.Reason = redactText(r.Reason)
		event.Budget = &r
	}
	if event.Fallback != nil {
		r := *event.Fallback
		r.ComposeRunID = redactText(r.ComposeRunID)
		r.Phase = redactText(r.Phase)
		r.FromCandidateID = redactText(r.FromCandidateID)
		r.ToCandidateID = redactText(r.ToCandidateID)
		r.Trigger = redactText(r.Trigger)
		r.Reason = redactText(r.Reason)
		event.Fallback = &r
	}
	return event
}

func redactStrings(values []string) []string {
	if values == nil {
		return nil
	}
	out := make([]string, len(values))
	for i := range values {
		out[i] = redactText(values[i])
	}
	return out
}

func redactStringMap(values map[string]string) map[string]string {
	if values == nil {
		return nil
	}
	out := make(map[string]string, len(values))
	for k, v := range values {
		redactedKey := redactText(k)
		if isSensitiveParameterKey(k) {
			out[redactedKey] = "[REDACTED]"
			continue
		}
		out[redactedKey] = redactText(v)
	}
	return out
}

var secretPatterns = []*regexp.Regexp{regexp.MustCompile(`(?i)bearer\s+[A-Za-z0-9._~+/=-]+`), regexp.MustCompile(`(?i)(?:api[_-]?key|token|secret|password|authorization|cookie)\s*["']?\s*[:=]\s*["']?[^"'\s,;}]+`), regexp.MustCompile(`(?i)\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b`)}

func redactText(value string) string {
	for _, p := range secretPatterns {
		value = p.ReplaceAllStringFunc(value, func(string) string { return "[REDACTED]" })
	}
	return value
}
