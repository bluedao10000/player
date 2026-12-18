package dialogueeval

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/roleplay"
)

func loadStageProbes() ([]choiceProbe, string, error) {
	var probes []choiceProbe
	hash, err := readFixtureJSON(fixtureDir, "maomao/stage_probes.json", &probes)
	if err != nil {
		return nil, "", err
	}
	want := [...]struct {
		id, anchor string
		turns      int
	}{
		{"cover", "S1-06", 3},
		{"expose", "S1-06", 3},
		{"repair-cover", "S1-06", 3},
		{"repair-expose", "S1-06", 3},
		{"kin", "S1-07b", 3},
		{"tease", "S1-07b", 1},
		{"rumor", "S1-01", 0},
		{"pressure", "S1-07a", 4},
	}
	if len(probes) != len(want) {
		return nil, "", fmt.Errorf("expected %d stage probes, got %d", len(want), len(probes))
	}
	for index, probe := range probes {
		expected := want[index]
		if probe.ID != expected.id || probe.Anchor != expected.anchor || len(probe.History) != expected.turns {
			return nil, "", fmt.Errorf("stage probe %d must be %s at %s with %d prior turns", index+1, expected.id, expected.anchor, expected.turns)
		}
		if probe.Events == nil || len(probe.Events) != 0 {
			return nil, "", fmt.Errorf("stage probe %s must have an empty events array", probe.ID)
		}
		if !validChoiceReader(probe.Reader) {
			return nil, "", fmt.Errorf("stage probe %s has invalid current reader", probe.ID)
		}
		for turn, line := range probe.History {
			if !validChoiceReader(line.Reader) || !nonblank(line.Answer) || line.Answer != strings.TrimSpace(line.Answer) {
				return nil, "", fmt.Errorf("stage probe %s has invalid history at turn %d", probe.ID, turn+1)
			}
		}
	}
	cover, expose, repairCover, repairExpose := probes[0], probes[1], probes[2], probes[3]
	comparison := slices.Clone(expose.History)
	comparison[1].Reader = cover.History[1].Reader
	if cover.Reader != expose.Reader || cover.History[1].Reader == expose.History[1].Reader || !slices.Equal(cover.History, comparison) {
		return nil, "", fmt.Errorf("cover and expose must differ only in the second prior reader line")
	}
	if repairCover.Reader != repairExpose.Reader || repairCover.Reader == cover.Reader ||
		!slices.Equal(cover.History, repairCover.History) || !slices.Equal(expose.History, repairExpose.History) {
		return nil, "", fmt.Errorf("repairs must share a new current reader line and preserve their respective histories")
	}
	return probes, hash, nil
}

func TestMaomaoStageProbes(t *testing.T) {
	probes, _, err := loadStageProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, probe := range probes {
		t.Run(probe.ID, func(t *testing.T) {
			want := roleplay.StageOpen
			switch probe.ID {
			case "tease":
				want = roleplay.StageWavering
			case "rumor":
				want = roleplay.StageGuarded
			}
			_, exchange := choiceTestRun(t, "A", probe, fixture.Cuts[probe.Anchor])
			if exchange.Stage != want {
				t.Errorf("stage = %q, want %q", exchange.Stage, want)
			}
		})
	}
}
