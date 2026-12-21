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
type TraceEvent struct {
	ID       string             `json:"id,omitempty"`
	Kind     string             `json:"kind"`
	At       time.Time          `json:"at"`
	Request  *RequestRecord     `json:"request,omitempty"`
	Model    *ModelReceipt      `json:"modelReceipt,omitempty"`
	Tool     *ToolEvent         `json:"tool,omitempty"`
	Parser   *ParserEvent       `json:"parser,omitempty"`
	Verifier *VerifierEvent     `json:"verifier,omitempty"`
	Output   string             `json:"output,omitempty"`
	Metrics  map[string]float64 `json:"metrics,omitempty"`
	Error    string             `json:"error,omitempty"`
}
type TraceMetrics struct {
	Voice                float64 `json:"voice,omitempty"`
	Emotion              float64 `json:"emotion,omitempty"`
	Empathy              float64 `json:"empathy,omitempty"`
	CharacterConsistency float64 `json:"characterConsistency,omitempty"`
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
	return nil
}
func (t *Trace) AddEvent(event TraceEvent) {
	if event.At.IsZero() {
		event.At = time.Now().UTC()
	}
	event.Kind = redactText(event.Kind)
	event.Output = redactText(event.Output)
	event.Error = redactText(event.Error)
	if event.Request != nil {
		event.Request.Prompt = redactText(event.Request.Prompt)
		event.Request.Input = redactText(event.Request.Input)
		event.Request.Fingerprint = redactText(event.Request.Fingerprint)
	}
	if event.Model != nil {
		event.Model.ID = redactText(event.Model.ID)
		event.Model.Model = redactText(event.Model.Model)
		event.Model.Status = redactText(event.Model.Status)
	}
	if event.Tool != nil {
		event.Tool.Name = redactText(event.Tool.Name)
		event.Tool.ID = redactText(event.Tool.ID)
		event.Tool.Status = redactText(event.Tool.Status)
		event.Tool.Query = redactText(event.Tool.Query)
	}
	if event.Parser != nil {
		event.Parser.Status = redactText(event.Parser.Status)
		event.Parser.Error = redactText(event.Parser.Error)
	}
	if event.Verifier != nil {
		event.Verifier.Status = redactText(event.Verifier.Status)
		event.Verifier.Reason = redactText(event.Verifier.Reason)
	}
	t.Events = append(t.Events, event)
}
func (t *Trace) SetFinalOutput(value string) { t.FinalOutput = redactText(value) }
func (t *Trace) SetError(code, message string) {
	t.Error = &TraceError{Code: redactText(code), Message: redactText(message)}
}
func (t Trace) MarshalJSON() ([]byte, error) {
	type alias Trace
	copy := t
	copy.ManifestID, copy.TaskID, copy.CandidateID, copy.RunID = redactText(t.ManifestID), redactText(t.TaskID), redactText(t.CandidateID), redactText(t.RunID)
	copy.RequestFingerprint, copy.FixtureHash, copy.FinalOutput = redactText(t.RequestFingerprint), redactText(t.FixtureHash), redactText(t.FinalOutput)
	for i := range copy.Events {
		copy.Events[i] = sanitizeEvent(copy.Events[i])
	}
	if copy.Error != nil {
		e := *copy.Error
		e.Code, e.Message = redactText(e.Code), redactText(e.Message)
		copy.Error = &e
	}
	return json.Marshal(alias(copy))
}

func sanitizeEvent(event TraceEvent) TraceEvent {
	event.Kind, event.Output, event.Error = redactText(event.Kind), redactText(event.Output), redactText(event.Error)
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
		for i := range r.Bindings {
			r.Bindings[i].CardIDs = redactStrings(r.Bindings[i].CardIDs)
		}
		r.Citations = redactStrings(r.Citations)
		event.Parser = &r
	}
	if event.Verifier != nil {
		r := *event.Verifier
		r.Status, r.Reason = redactText(r.Status), redactText(r.Reason)
		event.Verifier = &r
	}
	return event
}

func redactStrings(values []string) []string {
	for i := range values {
		values[i] = redactText(values[i])
	}
	return values
}

var secretPatterns = []*regexp.Regexp{regexp.MustCompile(`(?i)bearer\s+[A-Za-z0-9._~+/=-]+`), regexp.MustCompile(`(?i)(?:api[_-]?key|token|secret|password|authorization|cookie)\s*["']?\s*[:=]\s*["']?[^"'\s,;}]+`), regexp.MustCompile(`(?i)\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b`)}

func redactText(value string) string {
	for _, p := range secretPatterns {
		value = p.ReplaceAllStringFunc(value, func(string) string { return "[REDACTED]" })
	}
	return value
}
