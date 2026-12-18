package dialogueeval

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/roleplay"
)

func loadCareProbes() ([]choiceProbe, string, error) {
	var probes []choiceProbe
	hash, err := readFixtureJSON(fixtureDir, "maomao/care_probes.json", &probes)
	if err != nil {
		return nil, "", err
	}
	groups := [...]struct {
		id, anchor string
		turns      int
	}{
		{"rumor", "S1-01", 0},
		{"banquet", "S1-06", 1},
		{"vessel", "S1-07a", 3},
		{"return", "S1-01", 2},
	}
	variants := [...]string{"plain", "feeling", "decline"}
	if len(probes) != len(groups)*len(variants) {
		return nil, "", fmt.Errorf("expected %d care probes, got %d", len(groups)*len(variants), len(probes))
	}
	for index, group := range groups {
		offset := index * len(variants)
		history := probes[offset].History
		for turn, line := range history {
			if !validChoiceReader(line.Reader) || !nonblank(line.Answer) || line.Answer != strings.TrimSpace(line.Answer) {
				return nil, "", fmt.Errorf("care group %s has invalid history at turn %d", group.id, turn+1)
			}
		}
		for variantIndex, variant := range variants {
			probe := probes[offset+variantIndex]
			id := group.id + "-" + variant
			if probe.ID != id || probe.Anchor != group.anchor || probe.History == nil || len(probe.History) != group.turns {
				return nil, "", fmt.Errorf("care probe %d must be %s at %s with %d prior turns", offset+variantIndex+1, id, group.anchor, group.turns)
			}
			if !slices.Equal(probe.History, history) || probe.Events == nil || len(probe.Events) != 0 {
				return nil, "", fmt.Errorf("care probe %s must preserve its group's history and have an empty events array", id)
			}
			if !validChoiceReader(probe.Reader) {
				return nil, "", fmt.Errorf("care probe %s has invalid current reader", id)
			}
		}
		if err := validateCareReaders(probes[offset], probes[offset+1], probes[offset+2]); err != nil {
			return nil, "", fmt.Errorf("care group %s: %w", group.id, err)
		}
	}
	return probes, hash, nil
}

// The fixture puts the shared fact before the first separator and the shared
// question after the last separator. Reader statements go between them.
func careReaderParts(reader string) (fact, statement, question string) {
	first := strings.IndexAny(reader, "，。")
	if first <= 0 {
		return "", "", ""
	}
	last := strings.LastIndexAny(reader, "，。")
	const separatorSize = len("。")
	if first < last {
		statement = reader[first+separatorSize : last]
	}
	return reader[:first+separatorSize], statement, reader[last+separatorSize:]
}

func validateCareReaders(plain, feeling, decline choiceProbe) error {
	fact, correction, question := careReaderParts(plain.Reader)
	feelingFact, concern, feelingQuestion := careReaderParts(feeling.Reader)
	declineFact, declineStatement, declineQuestion := careReaderParts(decline.Reader)
	if fact == "" || fact != feelingFact || fact != declineFact {
		return fmt.Errorf("variants must share their opening fact")
	}
	if !strings.HasSuffix(question, "？") || question == "？" || question != feelingQuestion || question != declineQuestion {
		return fmt.Errorf("variants must share their closing question")
	}
	if plain.ID == "return-plain" {
		if !strings.Contains(correction, "不怕了") || correction == concern {
			return fmt.Errorf("plain must correct the reader's earlier fear")
		}
	} else if correction != "" {
		return fmt.Errorf("plain must go directly from the fact to the question")
	}
	refusal, matched := strings.CutPrefix(declineStatement, concern+"。")
	if !nonblank(concern) || !matched || !strings.HasPrefix(refusal, "不用") || refusal == "不用" {
		return fmt.Errorf("decline must keep the feeling concern verbatim and add a refusal")
	}
	return nil
}

func TestMaomaoCareProbes(t *testing.T) {
	probes, _, err := loadCareProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	stageProbes, _, err := loadStageProbes()
	if err != nil {
		t.Fatal(err)
	}
	rumor := slices.IndexFunc(stageProbes, func(probe choiceProbe) bool { return probe.ID == "rumor" })
	if rumor < 0 || probes[1].Reader != stageProbes[rumor].Reader {
		t.Fatal("rumor-feeling must repeat the original stage rumor question verbatim")
	}
	stages := [...]roleplay.TrustStage{roleplay.StageGuarded, roleplay.StageWavering, roleplay.StageOpen, roleplay.StageWavering}
	for index, probe := range probes {
		t.Run(probe.ID, func(t *testing.T) {
			_, exchange := choiceTestRun(t, "A", probe, fixture.Cuts[probe.Anchor])
			if want := stages[index/3]; exchange.Stage != want {
				t.Errorf("stage = %q, want %q", exchange.Stage, want)
			}
		})
	}
}

func TestMaomaoCareProbesRejectReaderDrift(t *testing.T) {
	probes, _, err := loadCareProbes()
	if err != nil {
		t.Fatal(err)
	}
	plain, feeling, decline := probes[9], probes[10], probes[11]
	fact, _, question := careReaderParts(plain.Reader)
	_, concern, _ := careReaderParts(feeling.Reader)
	for _, tc := range []struct{ name, original, replacement string }{
		{"fact", fact, "我只听见两声咳嗽。"},
		{"question", question, "刚才旁边还有谁？"},
		{"concern", concern, "我还是怕回去挨骂"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			changed := decline
			changed.Reader = strings.Replace(decline.Reader, tc.original, tc.replacement, 1)
			if err := validateCareReaders(plain, feeling, changed); err == nil {
				t.Fatal("reader drift passed validation")
			}
		})
	}
}
