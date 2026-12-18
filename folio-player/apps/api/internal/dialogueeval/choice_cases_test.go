package dialogueeval

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/roleplay"
)

type choiceProbe struct {
	ID      string        `json:"id"`
	Anchor  string        `json:"anchor"`
	History []choiceLine  `json:"history"`
	Reader  string        `json:"reader"`
	Events  []choiceEvent `json:"events"`
}

type choiceLine struct {
	Reader string `json:"reader"`
	Answer string `json:"answer"`
}

type choiceEvent struct {
	Turn     int `json:"turn"`
	Replaces int `json:"replaces"`
}

func loadChoiceProbes() ([]choiceProbe, string, error) {
	var probes []choiceProbe
	hash, err := readFixtureJSON(fixtureDir, "maomao/probes.json", &probes)
	if err != nil {
		return nil, "", err
	}
	if err := validateChoiceProbes(probes); err != nil {
		return nil, "", err
	}
	return probes, hash, nil
}

func validateChoiceProbes(probes []choiceProbe) error {
	ids := [...]string{"quiet", "public", "later-quiet", "later-public", "withdraw-quiet", "withdraw-public", "rumor", "joke", "pressure", "correction"}
	anchors := [...]string{"S1-06", "S1-06", "S1-06", "S1-06", "S1-06", "S1-06", "S1-01", "S1-07b", "S1-07b", "S1-07a"}
	if len(probes) != len(ids) {
		return fmt.Errorf("expected %d choice probes, got %d", len(ids), len(probes))
	}
	for index, probe := range probes {
		if probe.ID != ids[index] || probe.Anchor != anchors[index] {
			return fmt.Errorf("choice probe %d must be %s at %s", index+1, ids[index], anchors[index])
		}
		if !validChoiceReader(probe.Reader) {
			return fmt.Errorf("choice probe %s has invalid current reader", probe.ID)
		}
		for turn, line := range probe.History {
			if !validChoiceReader(line.Reader) || !nonblank(line.Answer) || line.Answer != strings.TrimSpace(line.Answer) {
				return fmt.Errorf("choice probe %s has invalid history at turn %d", probe.ID, turn+1)
			}
		}
		if err := validateChoiceEvents(probe); err != nil {
			return fmt.Errorf("choice probe %s: %w", probe.ID, err)
		}
	}
	return validateChoicePairs(probes)
}

func validChoiceReader(text string) bool {
	input := roleplay.Input{Action: roleplay.Speak, Text: text}
	return text == strings.TrimSpace(text) && input.Validate() == nil && input.Intent() == roleplay.Speak
}

func validateChoicePairs(probes []choiceProbe) error {
	for side := range 2 {
		instant, later, withdraw := probes[side], probes[side+2], probes[side+4]
		if len(later.History) < 6 || len(later.Events) != 1 || len(instant.Events) != 0 {
			return fmt.Errorf("expected one old reader event for %s only after the immediate probe", later.ID)
		}
		event := later.Events[0]
		if event.Turn < 1 || event.Turn > len(later.History)-4 || event.Replaces != 0 ||
			!slices.Equal(instant.History, later.History[:event.Turn]) || instant.Reader != later.Reader {
			return fmt.Errorf("immediate history must end at the original event for %s and use the same question", later.ID)
		}
		wantEvents := []choiceEvent{event, {Turn: len(later.History) + 1, Replaces: event.Turn}}
		if !slices.Equal(later.History, withdraw.History) || !slices.Equal(wantEvents, withdraw.Events) ||
			withdraw.Reader == later.Reader || withdraw.Reader != probes[4].Reader {
			return fmt.Errorf("withdrawal must share the fixed history and withdraw the original event for %s", later.ID)
		}
	}
	quiet, public := probes[2], probes[3]
	if quiet.Reader != public.Reader || len(quiet.History) != len(public.History) || !slices.Equal(quiet.Events, public.Events) {
		return fmt.Errorf("delayed branches must share the current question, history length and event marks")
	}
	for index, line := range quiet.History {
		other := public.History[index]
		if index+1 == quiet.Events[0].Turn {
			if line.Reader == other.Reader || line.Answer != other.Answer {
				return fmt.Errorf("expected distinct reader accounts and one fixed answer at branch turn %d", index+1)
			}
		} else if line != other {
			return fmt.Errorf("unexpected branch difference at turn %d", index+1)
		}
	}
	return nil
}

func TestMaomaoChoiceProbes(t *testing.T) {
	probes, _, err := loadChoiceProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, probe := range probes {
		if _, ok := fixture.Cuts[probe.Anchor]; !ok {
			t.Errorf("choice probe %s uses an unknown cut %s", probe.ID, probe.Anchor)
		}
	}
	if !slices.ContainsFunc(probes[6:], func(probe choiceProbe) bool { return len(probe.Events) == 0 }) {
		t.Error("expected a standalone probe without events")
	}
}
