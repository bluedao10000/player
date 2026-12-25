// Package storysession reduces reviewed, reader-owned fiction. Its write path
// has no access to the canonical assertion publication service.
package storysession

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio.local/apps/api/global/internal/service/exploration"
)

var ErrInvalid = errors.New("invalid story change")
var ErrConflict = errors.New("story branch changed")

type Event struct {
	Text string `json:"text"`
}
type Change struct {
	Subject string `json:"subject"`
	Key     string `json:"key"`
	Before  string `json:"before"`
	After   string `json:"after"`
}
type RelationshipChange struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Key    string `json:"key"`
	Before string `json:"before"`
	After  string `json:"after"`
}
type MemoryChange struct {
	ID      string   `json:"id"`
	Scope   string   `json:"scope"`
	Subject string   `json:"subject"`
	Text    string   `json:"text"`
	Quote   string   `json:"quote"`
	Action  string   `json:"action"`
	Related []string `json:"related"`
}
type Memory struct {
	MemoryChange
	Turn     string   `json:"turn"`
	Revision int64    `json:"revision"`
	Evidence []string `json:"evidenceReferences"`
}
type Finalization struct {
	Events              []Event              `json:"events"`
	StateChanges        []Change             `json:"stateChanges"`
	RelationshipChanges []RelationshipChange `json:"relationshipChanges"`
	Memories            []MemoryChange       `json:"memories"`
	Questions           []string             `json:"unresolvedQuestions"`
	Evidence            []string             `json:"evidenceReferences"`
}

// Understanding is a private, versioned projection made from the source receipts of
// a committed scene. Findings keep the TypeScript schema and its individual source anchors.
type Understanding struct {
	SchemaVersion    int               `json:"schemaVersion"`
	WorkVersion      string            `json:"workVersion"`
	BranchID         string            `json:"branchId"`
	BranchRevision   int64             `json:"branchRevision"`
	Revision         int64             `json:"revision"`
	SnapshotID       string            `json:"snapshotId"`
	ParentSnapshotID *string           `json:"parentSnapshotId"`
	Findings         []json.RawMessage `json:"findings"`
	Changes          []json.RawMessage `json:"changes"`
}

type State struct {
	Understanding *Understanding `json:"understanding,omitempty"`

	Characters    map[string]map[string]string            `json:"characters"`
	World         map[string]string                       `json:"world"`
	Relationships map[string]map[string]map[string]string `json:"relationships"`
	Memories      map[string]Memory                       `json:"memories"`
	Questions     []string                                `json:"unresolvedQuestions"`
	LastScene     string                                  `json:"lastScene"`
}

func Empty() State {
	return State{Characters: map[string]map[string]string{}, World: map[string]string{},
		Relationships: map[string]map[string]map[string]string{}, Memories: map[string]Memory{}, Questions: []string{}}
}
func word(value string, limit int) bool {
	return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= limit && !strings.ContainsRune(value, 0)
}
func key(value string) bool {
	return word(value, 96) && strings.TrimSpace(value) == value && !strings.ContainsFunc(value, unicode.IsControl) &&
		!slices.Contains([]string{"__proto__", "prototype", "constructor"}, value)
}
func unique(values []string, limit int) bool {
	seen := map[string]bool{}
	for _, v := range values {
		if !word(v, limit) || seen[v] {
			return false
		}
		seen[v] = true
	}
	return true
}
func invalid(reason string) error { return fmt.Errorf("%w: %s", ErrInvalid, reason) }

func Cast(state State, cards []exploration.Card) []string {
	names := map[string]bool{}
	for k := range state.Characters {
		names[k] = true
	}
	for _, c := range cards {
		if c.Kind == "character" && key(c.Title) {
			names[c.Title] = true
		}
		if c.Domain == "character" || c.Domain == "relationship" {
			if key(c.Subject) {
				names[c.Subject] = true
			}
		}
		if c.Domain == "relationship" && key(c.Object) {
			names[c.Object] = true
		}
		if key(c.Perspective) {
			names[c.Perspective] = true
		}
	}
	result := make([]string, 0, len(names))
	for name := range names {
		result = append(result, name)
	}
	sort.Strings(result)
	return result
}

// Reduce applies one complete turn to a detached state. Caller may persist it
// only after validating the branch head in the same transaction.
func Reduce(prior State, turn string, revision int64, question, scene string, cards []exploration.Card, f Finalization) (State, error) {
	if !word(scene, 12000) || len(f.Events) < 1 || len(f.Events) > 32 || f.StateChanges == nil || len(f.StateChanges) > 32 ||
		f.RelationshipChanges == nil || len(f.RelationshipChanges) > 32 || f.Memories == nil || len(f.Memories) > 32 ||
		f.Questions == nil || len(f.Questions) > 32 || !unique(f.Questions, 500) || len(f.Evidence) < 1 || len(f.Evidence) > 16 || !unique(f.Evidence, 256) {
		return State{}, invalid("invalid scene, collections or evidence")
	}
	evidence := map[string]bool{}
	for _, c := range cards {
		evidence[c.ID] = true
	}
	for _, ref := range f.Evidence {
		if !evidence[ref] {
			return State{}, invalid("unknown evidence reference")
		}
	}
	for _, event := range f.Events {
		if !word(event.Text, 1200) || !strings.Contains(scene, event.Text) {
			return State{}, invalid("event missing from scene")
		}
	}
	raw, err := json.Marshal(prior)
	if err != nil {
		return State{}, err
	}
	var state State
	if err = json.Unmarshal(raw, &state); err != nil {
		return State{}, err
	}
	cast := Cast(state, cards)
	person := func(subject string) bool {
		return key(subject) && subject != "world" && (slices.Contains(cast, subject) || strings.Contains(scene, subject))
	}
	put := func(fields map[string]string, k, before, after string) error {
		if !key(k) || !word(after, 1200) || fields[k] != before || before == after {
			return invalid("state transition does not match prior value")
		}
		fields[k] = after
		return nil
	}
	for _, c := range f.StateChanges {
		fields := state.World
		if c.Subject != "world" {
			if !person(c.Subject) {
				return State{}, invalid("unknown character")
			}
			if state.Characters[c.Subject] == nil {
				state.Characters[c.Subject] = map[string]string{}
			}
			fields = state.Characters[c.Subject]
		}
		if err := put(fields, c.Key, c.Before, c.After); err != nil {
			return State{}, err
		}
	}
	for _, r := range f.RelationshipChanges {
		if r.From == r.To || !person(r.From) || !person(r.To) {
			return State{}, invalid("unknown relationship")
		}
		if state.Relationships[r.From] == nil {
			state.Relationships[r.From] = map[string]map[string]string{}
		}
		if state.Relationships[r.From][r.To] == nil {
			state.Relationships[r.From][r.To] = map[string]string{}
		}
		if err := put(state.Relationships[r.From][r.To], r.Key, r.Before, r.After); err != nil {
			return State{}, err
		}
	}
	if err := applyMemories(&state, turn, revision, question, scene, person, f.Memories, f.Evidence); err != nil {
		return State{}, err
	}
	state.Questions = slices.Clone(f.Questions)
	state.LastScene = scene
	return state, nil
}

func applyMemories(state *State, turn string, revision int64, question, scene string, person func(string) bool, changes []MemoryChange, evidence []string) error {
	touched := map[string]bool{}
	for _, m := range changes {
		if !key(m.ID) || touched[m.ID] || !word(m.Quote, 1200) || !word(m.Text, 1200) || m.Related == nil || len(m.Related) > 32 || !unique(m.Related, 96) {
			return invalid("invalid memory")
		}
		touched[m.ID] = true
		original := scene
		switch m.Scope {
		case "character":
			if !person(m.Subject) {
				return invalid("unknown memory owner")
			}
		case "session":
			if m.Subject != "session" {
				return invalid("invalid session memory")
			}
		case "user":
			if m.Subject != "user" {
				return invalid("invalid user memory")
			}
			original = question
		default:
			return invalid("invalid private scope")
		}
		if !strings.Contains(original, m.Quote) || !strings.Contains(m.Quote, m.Text) {
			return invalid("memory lacks a literal anchor")
		}
		old, exists := state.Memories[m.ID]
		if exists && (old.Scope != m.Scope || old.Subject != m.Subject) {
			return invalid("memory owner changed")
		}
		for _, id := range m.Related {
			related, ok := state.Memories[id]
			if !ok || id == m.ID || related.Scope != m.Scope || related.Subject != m.Subject {
				return invalid("invalid associated memory")
			}
		}
		switch m.Action {
		case "memorize":
			if exists {
				return invalid("memory exists")
			}
		case "revise":
			if !exists {
				return invalid("memory missing")
			}
		case "associate":
			if !exists || len(m.Related) == 0 {
				return invalid("invalid association")
			}
		case "consolidate":
			if len(m.Related) < 2 {
				return invalid("consolidation needs two antecedents")
			}
		case "forget":
			if !exists || len(m.Related) > 0 {
				return invalid("memory missing or has new associations")
			}
			delete(state.Memories, m.ID)
			for id, remaining := range state.Memories {
				remaining.Related = slices.DeleteFunc(remaining.Related, func(link string) bool { return link == m.ID })
				state.Memories[id] = remaining
			}
			continue
		default:
			return invalid("unknown memory operation")
		}
		state.Memories[m.ID] = Memory{MemoryChange: m, Turn: turn, Revision: revision, Evidence: slices.Clone(evidence)}
	}
	return nil
}
