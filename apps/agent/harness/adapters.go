package harness

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"folio.local/apps/agent/exploration"
	"folio.local/apps/agent/roleplay"
)

// QualityMetrics keeps character quality as first-class output while retaining
// evidence and citation safety hooks for story answers.
type QualityMetrics = TraceMetrics

type RoleplayCase struct {
	ID          string              `json:"id"`
	Scene       roleplay.Scene      `json:"scene"`
	History     []roleplay.Exchange `json:"history,omitempty"`
	Questions   []string            `json:"questions"`
	FixtureHash string              `json:"fixtureHash,omitempty"`
}
type RoleplayResult struct {
	CaseID  string              `json:"caseId"`
	Turns   []roleplay.Exchange `json:"turns"`
	Metrics QualityMetrics      `json:"metrics"`
	Trace   Trace               `json:"trace"`
}
type RoleplayAdapter struct {
	ManifestID  string
	CandidateID string
	RunID       string
	ModelName   string
	Candidate   *CandidateConfig
	Model       roleplay.Model
	MetricsHook func(RoleplayResult) QualityMetrics
}

// DecodeRoleplayCase binds a checked-in fixture to the adapter input and
// carries its verified hash into the trace. It does not expose holdout writes.
func DecodeRoleplayCase(f Fixture) (RoleplayCase, error) {
	if err := f.Validate("role-dialogue"); err != nil {
		return RoleplayCase{}, fmt.Errorf("roleplay adapter: invalid fixture: %w", err)
	}
	var c RoleplayCase
	if err := json.Unmarshal(f.Payload, &c); err != nil {
		return c, fmt.Errorf("roleplay adapter: decode fixture: %w", err)
	}
	c.ID, c.FixtureHash = f.ID, f.HashSHA256
	return c, nil
}

func (a RoleplayAdapter) Run(ctx context.Context, c RoleplayCase) (RoleplayResult, error) {
	if strings.TrimSpace(c.ID) == "" || a.Model == nil || len(c.Questions) == 0 {
		return RoleplayResult{}, errors.New("roleplay adapter: case id, model and questions are required")
	}
	runID := a.RunID
	if runID == "" {
		runID = c.ID
	}
	tr := NewTrace(a.ManifestID, c.ID, a.CandidateID, runID, c.FixtureHash)
	tr.RequestFingerprint = RequestFingerprint([]byte(strings.Join(c.Questions, "\n")))
	state := roleplay.State{Mode: roleplay.Acting, Turns: append([]roleplay.Exchange(nil), c.History...)}
	model := recordingRoleplayModel{model: a.Model, modelName: adapterModelName(a.ModelName), candidate: a.Candidate, trace: &tr}
	for i, question := range c.Questions {
		if strings.TrimSpace(question) == "" {
			return RoleplayResult{}, fmt.Errorf("roleplay adapter: question %d is empty", i)
		}
		next, err := roleplay.Turn(ctx, model, c.Scene, state, roleplay.Input{ID: fmt.Sprint(i + 1), Action: roleplay.Speak, Text: question}, "zh-CN")
		if err != nil {
			tr.SetError("turn_failed", err.Error())
			return RoleplayResult{CaseID: c.ID, Turns: state.Turns, Trace: tr}, err
		}
		state = next
		tr.AddEvent(TraceEvent{Kind: "parser", Parser: &ParserEvent{Status: "accepted"}})
		tr.AddEvent(TraceEvent{Kind: "verifier", Verifier: &VerifierEvent{Status: "pass", Reason: "roleplay hard guards only"}})
	}
	result := RoleplayResult{CaseID: c.ID, Turns: state.Turns, Trace: tr}
	if a.MetricsHook != nil {
		result.Metrics = a.MetricsHook(result)
		result.Trace.Metrics = result.Metrics
	}
	if len(state.Turns) > 0 {
		result.Trace.SetFinalOutput(state.Turns[len(state.Turns)-1].Answer)
	}
	return result, nil
}

type recordingRoleplayModel struct {
	model     roleplay.Model
	modelName string
	candidate *CandidateConfig
	trace     *Trace
}

func (m recordingRoleplayModel) Roleplay(ctx context.Context, instructions, prompt string) (string, error) {
	effective := instructions
	if m.candidate != nil {
		var err error
		effective, err = ApplyCandidatePrompt(instructions, *m.candidate)
		if err != nil {
			ev := TraceEvent{Kind: "model", Request: &RequestRecord{Input: prompt, Fingerprint: RequestFingerprint([]byte(prompt))}, Model: &ModelReceipt{ID: m.trace.RunID, Model: m.modelName, Status: "error"}, Error: err.Error()}
			m.trace.AddEvent(ev)
			return "", err
		}
	}
	out, err := m.model.Roleplay(ctx, effective, prompt)
	ev := TraceEvent{Kind: "model", Request: &RequestRecord{Prompt: effective, Input: prompt, Fingerprint: RequestFingerprint([]byte(prompt))}, Model: &ModelReceipt{ID: m.trace.RunID, Model: m.modelName, Status: "ok"}, Output: out}
	if err != nil {
		ev.Model.Status = "error"
		ev.Error = err.Error()
	}
	m.trace.AddEvent(ev)
	return out, err
}

type StoryCard struct {
	ID     string `json:"id"`
	Text   string `json:"text"`
	Href   string `json:"href,omitempty"`
	Title  string `json:"title,omitempty"`
	Source string `json:"source,omitempty"`
}
type StoryCase struct {
	ID          string                     `json:"id"`
	Work        string                     `json:"work"`
	Title       string                     `json:"title"`
	Edition     string                     `json:"edition"`
	Chapter     string                     `json:"chapter"`
	Scene       string                     `json:"scene,omitempty"`
	Question    string                     `json:"question"`
	History     []exploration.HistoryEntry `json:"history,omitempty"`
	Cards       []StoryCard                `json:"cards"`
	FixtureHash string                     `json:"fixtureHash,omitempty"`
}
type StoryResult struct {
	CaseID    string         `json:"caseId"`
	Answer    string         `json:"answer"`
	FollowUps []string       `json:"followUps,omitempty"`
	Outcome   string         `json:"outcome"`
	Status    string         `json:"status"`
	Metrics   QualityMetrics `json:"metrics"`
	Trace     Trace          `json:"trace"`
}
type StoryAdapter struct {
	ManifestID  string
	CandidateID string
	RunID       string
	ModelName   string
	Candidate   *CandidateConfig
	Model       exploration.StreamModel
	MetricsHook func(StoryResult) QualityMetrics
}

// DecodeStoryCase binds a fixed evidence fixture to the offline story adapter.
func DecodeStoryCase(f Fixture) (StoryCase, error) {
	if err := f.Validate("story-qa"); err != nil {
		return StoryCase{}, fmt.Errorf("story adapter: invalid fixture: %w", err)
	}
	var c StoryCase
	if err := json.Unmarshal(f.Payload, &c); err != nil {
		return c, fmt.Errorf("story adapter: decode fixture: %w", err)
	}
	c.ID, c.FixtureHash = f.ID, f.HashSHA256
	return c, nil
}

func (a StoryAdapter) Run(ctx context.Context, c StoryCase) (StoryResult, error) {
	if strings.TrimSpace(c.ID) == "" || a.Model == nil || strings.TrimSpace(c.Question) == "" || len(c.Cards) == 0 {
		return StoryResult{}, errors.New("story adapter: id, model, question and cards are required")
	}
	runID := a.RunID
	if runID == "" {
		runID = c.ID
	}
	tr := NewTrace(a.ManifestID, c.ID, a.CandidateID, runID, c.FixtureHash)
	tr.RequestFingerprint = RequestFingerprint([]byte(c.Question))
	title := c.Title
	if title == "" {
		title = c.Work
	}
	if title == "" {
		return StoryResult{}, errors.New("story adapter: title or work is required")
	}
	pos := exploration.Position{Kind: "chapter", Chapter: c.Chapter, Scene: c.Scene, Anchor: c.Cards[len(c.Cards)-1].ID}
	if pos.Scene != "" {
		pos.Kind = "scene"
	}
	material := exploration.Context{Title: title, Edition: c.Edition, Position: pos, History: append([]exploration.HistoryEntry(nil), c.History...)}
	for _, card := range c.Cards {
		material.AddReference("", exploration.Card{ID: card.ID, Kind: "evidence", Text: card.Text, Href: card.Href, Title: card.Title, Source: card.Source})
	}
	model := recordingStoryModel{model: a.Model, modelName: adapterModelName(a.ModelName), candidate: a.Candidate, trace: &tr}
	tools := &fixedStoryTools{trace: &tr}
	result, err := (exploration.Orchestrator{Model: model, Locale: "zh-CN"}).Execute(ctx, c.Question, material, tools)
	if err != nil {
		tr.SetError("turn_failed", err.Error())
		return StoryResult{CaseID: c.ID, Outcome: result.Outcome, Status: result.AnswerStatus, Trace: tr}, err
	}
	tr.AddEvent(TraceEvent{Kind: "tool", Tool: &ToolEvent{Name: "search_web", Status: "not_used_offline"}})
	parserEvent := ParserEvent{Status: "accepted"}
	for _, binding := range tools.bindings {
		parserEvent.Bindings = append(parserEvent.Bindings, BindingRecord{Paragraph: binding.Paragraph, CardIDs: append([]string(nil), binding.CardIDs...)})
	}
	for i := range tools.cards {
		parserEvent.Citations = append(parserEvent.Citations, fmt.Sprintf("c%d:%s", i+1, tools.cards[i].ID))
	}
	tr.AddEvent(TraceEvent{Kind: "parser", Parser: &parserEvent})
	tr.AddEvent(TraceEvent{Kind: "verifier", Verifier: &VerifierEvent{Status: "pass", Reason: "fixed evidence and citation parser"}})
	out := StoryResult{CaseID: c.ID, Answer: tools.answer, FollowUps: append([]string(nil), tools.followUps...), Outcome: result.Outcome, Status: result.AnswerStatus, Trace: tr}
	out.Trace.SetFinalOutput(out.Answer)
	// Parsing proves citation integrity only. A separate judge or an
	// explicitly injected hook must supply the semantic evidence score.
	out.Metrics.CitationSafety = storyCitationIntegrity(tools.bindings, c.Cards)
	if a.MetricsHook != nil {
		out.Metrics = a.MetricsHook(out)
		out.Trace.AddEvent(TraceEvent{Kind: "metrics", Metrics: storyObservations(out.Metrics)})
	} else {
		out.Trace.AddEvent(TraceEvent{Kind: "parser_metrics", Metrics: map[string]float64{MetricCitationSafety: out.Metrics.CitationSafety}})
	}
	out.Trace.Metrics = out.Metrics
	return out, nil
}

func storyObservations(m QualityMetrics) map[string]float64 {
	return map[string]float64{MetricEvidence: m.Evidence, MetricCitationSafety: m.CitationSafety}
}

func storyCitationIntegrity(bindings []exploration.EvidenceBinding, cards []StoryCard) float64 {
	if len(bindings) == 0 {
		return 0
	}
	known := make(map[string]bool, len(cards))
	for _, card := range cards {
		known[card.ID] = true
	}
	for _, binding := range bindings {
		if len(binding.CardIDs) == 0 {
			return 0
		}
		for _, id := range binding.CardIDs {
			if !known[id] {
				return 0
			}
		}
	}
	return 1
}

type recordingStoryModel struct {
	model     exploration.StreamModel
	modelName string
	candidate *CandidateConfig
	trace     *Trace
}

func (m recordingStoryModel) Stream(ctx context.Context, prompt, input string, yield func(string) error) error {
	effective := prompt
	if m.candidate != nil {
		var err error
		effective, err = ApplyCandidatePrompt(prompt, *m.candidate)
		if err != nil {
			ev := TraceEvent{Kind: "model", Request: &RequestRecord{Input: input, Fingerprint: RequestFingerprint([]byte(input))}, Model: &ModelReceipt{ID: m.trace.RunID, Model: m.modelName, Status: "error"}, Error: err.Error()}
			m.trace.AddEvent(ev)
			return err
		}
	}
	err := m.model.Stream(ctx, effective, input, yield)
	ev := TraceEvent{Kind: "model", Request: &RequestRecord{Prompt: effective, Input: input, Fingerprint: RequestFingerprint([]byte(input))}, Model: &ModelReceipt{ID: m.trace.RunID, Model: m.modelName, Status: "ok"}}
	if err != nil {
		ev.Model.Status = "error"
		ev.Error = err.Error()
	}
	m.trace.AddEvent(ev)
	return err
}

func adapterModelName(name string) string {
	if trimmed := strings.TrimSpace(name); trimmed != "" {
		return trimmed
	}
	return "offline-adapter"
}

// RoleplayModelFactory constructs or selects a roleplay.Model purely from
// CandidateConfig so callers never hardcode models or vendors inside harness.
type RoleplayModelFactory func(CandidateConfig) (roleplay.Model, error)

// RoleplayCandidateRunner connects the offline RoleplayAdapter to CandidateRunner
// and the Propose-Compose generator without modifying online roleplay paths.
type RoleplayCandidateRunner struct {
	ManifestID   string
	DefaultModel string
	Model        roleplay.Model
	ModelFactory RoleplayModelFactory
	MetricsHook  func(RoleplayResult) QualityMetrics
}

func (r RoleplayCandidateRunner) Run(ctx context.Context, cfg CandidateConfig, fixture Fixture) (Trace, error) {
	if err := ValidateCandidateConfig(cfg); err != nil {
		return Trace{}, fmt.Errorf("roleplay runner: %w", err)
	}
	rc, err := DecodeRoleplayCase(fixture)
	if err != nil {
		return Trace{}, err
	}
	clonedCfg := cloneCandidateConfig(cfg)
	model := r.Model
	if r.ModelFactory != nil {
		model, err = r.ModelFactory(cloneCandidateConfig(clonedCfg))
		if err != nil {
			return Trace{}, fmt.Errorf("roleplay runner: model factory: %w", err)
		}
	}
	if model == nil {
		return Trace{}, errors.New("roleplay runner: model is required")
	}
	manifestID := strings.TrimSpace(r.ManifestID)
	if manifestID == "" {
		manifestID = "offline"
	}
	candidateID := StableCandidateID(manifestID, clonedCfg)
	modelName := strings.TrimSpace(clonedCfg.Model)
	if modelName == "" {
		modelName = strings.TrimSpace(r.DefaultModel)
	}
	adapter := RoleplayAdapter{
		ManifestID:  manifestID,
		CandidateID: candidateID,
		RunID:       candidateID + "/" + fixture.ID,
		ModelName:   modelName,
		Candidate:   &clonedCfg,
		Model:       model,
		MetricsHook: r.MetricsHook,
	}
	res, err := adapter.Run(ctx, rc)
	return res.Trace, err
}

// StoryModelFactory constructs or selects an exploration.StreamModel purely
// from CandidateConfig without hardcoding models or vendors.
type StoryModelFactory func(CandidateConfig) (exploration.StreamModel, error)

// StoryCandidateRunner connects the offline StoryAdapter to CandidateRunner and
// the Propose-Compose generator without modifying online exploration paths.
type StoryCandidateRunner struct {
	ManifestID   string
	DefaultModel string
	Model        exploration.StreamModel
	ModelFactory StoryModelFactory
	MetricsHook  func(StoryResult) QualityMetrics
}

func (r StoryCandidateRunner) Run(ctx context.Context, cfg CandidateConfig, fixture Fixture) (Trace, error) {
	if err := ValidateCandidateConfig(cfg); err != nil {
		return Trace{}, fmt.Errorf("story runner: %w", err)
	}
	sc, err := DecodeStoryCase(fixture)
	if err != nil {
		return Trace{}, err
	}
	clonedCfg := cloneCandidateConfig(cfg)
	model := r.Model
	if r.ModelFactory != nil {
		model, err = r.ModelFactory(cloneCandidateConfig(clonedCfg))
		if err != nil {
			return Trace{}, fmt.Errorf("story runner: model factory: %w", err)
		}
	}
	if model == nil {
		return Trace{}, errors.New("story runner: model is required")
	}
	manifestID := strings.TrimSpace(r.ManifestID)
	if manifestID == "" {
		manifestID = "offline"
	}
	candidateID := StableCandidateID(manifestID, clonedCfg)
	modelName := strings.TrimSpace(clonedCfg.Model)
	if modelName == "" {
		modelName = strings.TrimSpace(r.DefaultModel)
	}
	adapter := StoryAdapter{
		ManifestID:  manifestID,
		CandidateID: candidateID,
		RunID:       candidateID + "/" + fixture.ID,
		ModelName:   modelName,
		Candidate:   &clonedCfg,
		Model:       model,
		MetricsHook: r.MetricsHook,
	}
	res, err := adapter.Run(ctx, sc)
	return res.Trace, err
}

type fixedStoryTools struct {
	trace     *Trace
	answer    string
	followUps []string
	bindings  []exploration.EvidenceBinding
	cards     []exploration.Card
}

func (t *fixedStoryTools) EmitPreview(string, int) {}
func (t *fixedStoryTools) BeginTool(name, query string) (exploration.ToolReceipt, error) {
	t.trace.AddEvent(TraceEvent{Kind: "tool", Tool: &ToolEvent{Name: name, Query: query, Status: "blocked_offline"}})
	return exploration.ToolReceipt{}, errors.New("offline adapter: tool egress disabled")
}
func (t *fixedStoryTools) EndTool(int64, []exploration.Card, string, string, *int) error {
	return errors.New("offline adapter: tool egress disabled")
}
func (t *fixedStoryTools) Search(context.Context, string) ([]exploration.Card, error) {
	return nil, errors.New("offline adapter: tool egress disabled")
}
func (t *fixedStoryTools) Publish(answer string, cards []exploration.Card, u exploration.CompanionUpdate) error {
	t.cards = append([]exploration.Card(nil), cards...)
	t.bindings = append([]exploration.EvidenceBinding(nil), u.Bindings...)
	if u.Final {
		t.answer = answer
		t.followUps = append([]string(nil), u.FollowUps...)
	}
	return nil
}
