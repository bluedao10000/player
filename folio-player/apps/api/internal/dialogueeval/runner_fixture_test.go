package dialogueeval

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"folio.local/agent/roleplay"
)

const fixtureDir = "../../../../../folio-agent/evals/dialogue"

type labFixture struct {
	Cases        []labCase
	Cuts         map[string]cut
	CasesSHA256  string
	CutsSHA256   string
	BundleSHA256 string
}

func loadLabCases(dir string) (labFixture, error) {
	var fixture labFixture
	var caseFile struct {
		DevelopmentCases []labCase `json:"development_cases"`
	}
	var err error
	if fixture.CasesSHA256, err = readFixtureJSON(dir, "cases.json", &caseFile); err != nil {
		return labFixture{}, err
	}
	fixture.Cases = caseFile.DevelopmentCases
	return fixture, fixture.validateCases()
}

func loadLabFixture(dir string) (labFixture, error) {
	fixture, err := loadLabCases(dir)
	if err != nil {
		return labFixture{}, err
	}
	if fixture.CutsSHA256, err = readFixtureJSON(dir, "cuts.json", &fixture.Cuts); err != nil {
		return labFixture{}, err
	}
	if len(fixture.Cuts) != 4 {
		return labFixture{}, errors.New("expected four cuts")
	}
	for _, anchor := range []string{"S1-01", "S1-06", "S1-07a", "S1-07b"} {
		id := strings.ToLower(anchor)
		chapter := "fixture-" + id[:5]
		source := "/work/dialogue-fixture-maomao/chapter/" + chapter + "#" + id
		if err := validateLabCut(fixture.Cuts[anchor], id, chapter, source); err != nil {
			return labFixture{}, fmt.Errorf("cut %s: %w", anchor, err)
		}
	}
	return fixture, nil
}

func readFixtureJSON(dir, filename string, dst any) (string, error) {
	data, err := os.ReadFile(filepath.Join(dir, filename))
	if err != nil {
		return "", err
	}
	if err := decodeFixtureJSON(data, dst, true); err != nil {
		return "", fmt.Errorf("%s: %w", filename, err)
	}
	return sha256Hex(data), nil
}

// Reject duplicate keys before projection so neither fixture nor model receipt
// can silently overwrite its declared mapping during decoding.
func decodeFixtureJSON(data []byte, dst any, strict bool) error {
	if !utf8.Valid(data) || !json.Valid(data) {
		return errors.New("invalid JSON or UTF-8")
	}
	keys := json.NewDecoder(bytes.NewReader(data))
	keys.UseNumber()
	if err := uniqueJSONKeys(keys); err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if strict {
		decoder.DisallowUnknownFields()
	}
	return decoder.Decode(dst)
}

func uniqueJSONKeys(decoder *json.Decoder) error {
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	switch token {
	case json.Delim('{'):
		seen := map[string]bool{}
		for decoder.More() {
			key, err := decoder.Token()
			if err != nil {
				return err
			}
			// encoding/json also matches struct fields case-insensitively.
			name := strings.ToLower(key.(string))
			if seen[name] {
				return fmt.Errorf("duplicate JSON key %q", key)
			}
			seen[name] = true
			if err := uniqueJSONKeys(decoder); err != nil {
				return err
			}
		}
	case json.Delim('['):
		for decoder.More() {
			if err := uniqueJSONKeys(decoder); err != nil {
				return err
			}
		}
	default:
		return nil
	}
	_, err = decoder.Token()
	return err
}

func (f labFixture) validateCases() error {
	anchors := map[string]string{
		"R01": "S1-01", "R02": "S1-06", "R03": "S1-06", "R04": "S1-06", "R05": "S1-07b", "R06": "S1-07a",
		"Q01": "S1-01", "Q02": "S1-06", "Q03": "S1-06", "Q04": "S1-06", "Q05": "S1-07b", "Q06": "S1-07a",
	}
	if len(f.Cases) != len(anchors) {
		return errors.New("expected twelve cases")
	}
	pairs := map[string]string{"R02": "R03", "R03": "R02"}
	seen := map[string]labCase{}
	for _, c := range f.Cases {
		wantAnchor, known := anchors[c.ID]
		if !known || c.Anchor != wantAnchor || seen[c.ID].ID != "" || c.PairedWith != pairs[c.ID] {
			return fmt.Errorf("invalid or duplicate case mapping %q", c.ID)
		}
		mode := "companion"
		if strings.HasPrefix(c.ID, "R") {
			mode = "roleplay"
		}
		if c.Mode != mode || len(c.Turns) != 4 {
			return fmt.Errorf("case %s must have four %s turns", c.ID, mode)
		}
		for index, turn := range c.Turns {
			in := roleplay.Input{Action: roleplay.Speak, Text: turn.Reader}
			if turn.Reader != strings.TrimSpace(turn.Reader) || in.Validate() != nil || (mode == "roleplay" && in.Intent() != roleplay.Speak) {
				return fmt.Errorf("case %s has invalid reader turn %d", c.ID, index+1)
			}
		}
		if c.ID == "R03" {
			prefix := seen[c.PairedWith].Turns
			if len(prefix) != 4 || prefix[0] != c.Turns[0] || prefix[1] == c.Turns[1] || prefix[2] != c.Turns[2] || prefix[3] != c.Turns[3] {
				return errors.New("R02 and R03 must share the first turn and follow-ups, with distinct second turns")
			}
		}
		seen[c.ID] = c
	}
	return nil
}

func validateLabCut(c cut, id, chapter, source string) error {
	if c.Scene.ID != id || c.Source != source || !roleplay.ValidSlug(c.Scene.Character) {
		return errors.New("scene identity or source outside the frozen cut")
	}
	if !nonblank(c.Scene.CharacterName, c.Scene.Label, c.Scene.Prompt, c.Scene.ReaderIdentity, c.Scene.Opening, c.Scene.Disposition, c.Scene.Situation, c.Scene.Goal) || len(c.Scene.Predictions) != 0 {
		return errors.New("scene must give a complete local setup without predictions")
	}
	if len(c.Facts) == 0 || !nonblank(c.Facts...) || len(c.Scene.Knowledge) == 0 || len(c.Scene.Evidence) == 0 {
		return errors.New("missing frozen baseline facts, knowledge or evidence")
	}
	for _, item := range c.Scene.Knowledge {
		if strings.TrimSpace(item.Text) == "" || !validKnowledge(item.Kind) {
			return errors.New("invalid role knowledge")
		}
	}
	for _, evidence := range c.Scene.Evidence {
		if evidence.Chapter != chapter || evidence.Scene != id || evidence.URL != c.Source || strings.TrimSpace(evidence.Label) == "" {
			return errors.New("scene evidence outside the frozen cut")
		}
	}
	if voice := c.Scene.Voice; voice != nil {
		if err := voice.Validate(chapter); err != nil {
			return fmt.Errorf("invalid scene voice: %w", err)
		}
		for _, sample := range voice.Samples {
			if sample.Source != c.Source {
				return errors.New("voice sample outside the frozen cut")
			}
		}
	}
	cards := map[string]bool{}
	for _, card := range c.Cards {
		if !roleplay.ValidSlug(card.ID) || cards[card.ID] || !nonblank(card.Text) || card.Source != c.Source || len(card.Keywords) == 0 || !nonblank(card.Keywords...) {
			return fmt.Errorf("invalid cut card %q", card.ID)
		}
		if (card.Kind != "fact" && card.Kind != "reading" && card.Kind != "meme") || (card.Knowledge != "" && (card.Kind != "fact" || !validKnowledge(card.Knowledge))) {
			return fmt.Errorf("invalid card type or role awareness for %q", card.ID)
		}
		cards[card.ID] = true
	}
	for _, link := range c.Links {
		if link.From == link.To || !cards[link.From] || !cards[link.To] || link.Source != c.Source || !nonblank(link.Relation) {
			return fmt.Errorf("link %q to %q outside the frozen cut", link.From, link.To)
		}
	}
	return nil
}

func validKnowledge(kind string) bool {
	return kind == "witnessed" || kind == "heard" || kind == "inferred"
}

func nonblank(values ...string) bool {
	for _, value := range values {
		if strings.TrimSpace(value) == "" {
			return false
		}
	}
	return true
}
