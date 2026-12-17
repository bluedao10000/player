package dialogueeval

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"folio.local/agent/roleplay"
)

const maxReviewedBundleSize = 1 << 20

type reviewedBundle struct {
	SchemaVersion int                        `json:"schema_version"`
	Kind          string                     `json:"kind"`
	WorkSlug      string                     `json:"work_slug"`
	Version       int64                      `json:"version"`
	Revision      int64                      `json:"revision"`
	Season        int                        `json:"season"`
	Provenance    string                     `json:"provenance"`
	Reviewer      string                     `json:"reviewer"`
	ReviewedAt    string                     `json:"reviewed_at"`
	Bindings      map[string]reviewedBinding `json:"bindings"`
	Cuts          map[string]cut             `json:"cuts"`
}

type reviewedBinding struct {
	WorkSlug       string                  `json:"work_slug"`
	Version        int64                   `json:"version"`
	Revision       int64                   `json:"revision"`
	Episode        int                     `json:"episode"`
	Chapter        string                  `json:"chapter"`
	Scene          string                  `json:"scene"`
	StopMS         int                     `json:"stop_ms"`
	Source         string                  `json:"source"`
	Character      string                  `json:"character"`
	CharacterName  string                  `json:"character_name"`
	ReaderIdentity string                  `json:"reader_identity"`
	RoleKnowledge  []roleplay.Knowledge    `json:"role_knowledge"`
	Cards          map[string]reviewedCard `json:"cards"`
}

type reviewedCard struct {
	Kind      string  `json:"kind"`
	Knowledge *string `json:"knowledge"`
}

func loadReviewedLabFixture(path, expectedSHA256 string) (labFixture, reviewedBundle, error) {
	bundle, err := loadReviewedBundle(path, expectedSHA256)
	if err != nil {
		return labFixture{}, reviewedBundle{}, err
	}
	fixture, err := loadLabCases(fixtureDir)
	if err != nil {
		return labFixture{}, reviewedBundle{}, err
	}
	fixture.Cuts, fixture.CutsSHA256, fixture.BundleSHA256 = bundle.Cuts, expectedSHA256, expectedSHA256
	return fixture, bundle, nil
}

func loadReviewedBundle(path, expectedSHA256 string) (reviewedBundle, error) {
	if path == "" || expectedSHA256 == "" {
		return reviewedBundle{}, errors.New("set both FOLIO_DIALOGUE_BUNDLE and FOLIO_DIALOGUE_BUNDLE_SHA256")
	}
	if !filepath.IsAbs(path) {
		return reviewedBundle{}, errors.New("FOLIO_DIALOGUE_BUNDLE must be an absolute path")
	}
	if _, err := hex.DecodeString(expectedSHA256); err != nil || len(expectedSHA256) != 64 || strings.ToLower(expectedSHA256) != expectedSHA256 {
		return reviewedBundle{}, errors.New("FOLIO_DIALOGUE_BUNDLE_SHA256 must be a lowercase SHA-256 hex digest")
	}
	info, err := os.Stat(path)
	if err != nil {
		return reviewedBundle{}, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxReviewedBundleSize {
		return reviewedBundle{}, errors.New("dialogue bundle must be a regular file of at most 1 MiB")
	}
	file, err := os.Open(path)
	if err != nil {
		return reviewedBundle{}, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxReviewedBundleSize+1))
	if err != nil {
		return reviewedBundle{}, err
	}
	if len(data) > maxReviewedBundleSize || sha256Hex(data) != expectedSHA256 {
		return reviewedBundle{}, errors.New("dialogue bundle SHA-256 does not match the pinned digest")
	}
	var bundle reviewedBundle
	if err := decodeFixtureJSON(data, &bundle, true); err != nil {
		return reviewedBundle{}, fmt.Errorf("decode dialogue bundle: %w", err)
	}
	var fields any
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&fields); err != nil {
		return reviewedBundle{}, err
	}
	if err := checkBundleFieldNames(fields, reflect.TypeFor[reviewedBundle]()); err != nil {
		return reviewedBundle{}, err
	}
	var synthetic map[string]cut
	if _, err := readFixtureJSON(fixtureDir, "cuts.json", &synthetic); err != nil {
		return reviewedBundle{}, err
	}
	if err := bundle.validate(synthetic); err != nil {
		return reviewedBundle{}, err
	}
	return bundle, nil
}

// Go accepts differently cased struct fields. The blind exporter reads the
// same original JSON bytes, so every struct key must match its declared tag.
func checkBundleFieldNames(value any, schema reflect.Type) error {
	if schema.Kind() == reflect.Pointer {
		schema = schema.Elem()
	}
	switch value := value.(type) {
	case map[string]any:
		if schema.Kind() == reflect.Map {
			for _, child := range value {
				if err := checkBundleFieldNames(child, schema.Elem()); err != nil {
					return err
				}
			}
			return nil
		}
		fields := make(map[string]reflect.Type, schema.NumField())
		for i := range schema.NumField() {
			field := schema.Field(i)
			name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
			fields[name] = field.Type
		}
		for key, child := range value {
			field, ok := fields[key]
			if !ok {
				return fmt.Errorf("noncanonical dialogue bundle field %q", key)
			}
			if err := checkBundleFieldNames(child, field); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range value {
			if err := checkBundleFieldNames(child, schema.Elem()); err != nil {
				return err
			}
		}
	}
	return nil
}

func (b reviewedBundle) validate(synthetic map[string]cut) error {
	if b.SchemaVersion != 1 || b.Kind != "reviewed-local-control" || b.Season != 1 || b.Version <= 0 || b.Revision <= 0 || !reviewedSlug(b.WorkSlug) {
		return errors.New("invalid reviewed dialogue bundle format or publication scope")
	}
	if at, err := time.Parse(time.RFC3339, b.ReviewedAt); err != nil || at.IsZero() || !nonblank(b.Reviewer, b.Provenance) {
		return errors.New("dialogue bundle requires provenance, a reviewer, and an RFC3339 review time")
	}
	positions := []struct {
		anchor  string
		episode int
	}{{"S1-01", 1}, {"S1-06", 6}, {"S1-07a", 7}, {"S1-07b", 7}}
	if len(b.Bindings) != len(positions) || len(b.Cuts) != len(positions) {
		return errors.New("bundle requires exactly four development bindings and cuts")
	}
	episodes := map[string]int{}
	scenes := map[string]bool{}
	cardIDs := map[string]bool{}
	cast := b.Bindings["S1-01"]
	for _, pos := range positions {
		binding, hasBinding := b.Bindings[pos.anchor]
		c, hasCut := b.Cuts[pos.anchor]
		if !hasBinding || !hasCut || binding.WorkSlug != b.WorkSlug || binding.Version != b.Version || binding.Revision != b.Revision || binding.Episode != pos.episode {
			return fmt.Errorf("binding %s does not match the reviewed publication scope or episode", pos.anchor)
		}
		if !reviewedSlug(binding.Chapter) || !reviewedSlug(binding.Scene) || binding.StopMS <= 0 || scenes[binding.Scene] {
			return fmt.Errorf("binding %s needs a unique scene and an explicit stop time", pos.anchor)
		}
		if !reviewedSlug(binding.Character) || binding.Character != cast.Character || binding.CharacterName != cast.CharacterName {
			return fmt.Errorf("binding %s does not use the same reviewed role across the four stops", pos.anchor)
		}
		if episode := episodes[binding.Chapter]; episode != 0 && episode != binding.Episode {
			return fmt.Errorf("binding %s reuses a chapter from another episode", pos.anchor)
		}
		episodes[binding.Chapter] = binding.Episode
		scenes[binding.Scene] = true
		if err := binding.validateCut(c, synthetic, cardIDs); err != nil {
			return fmt.Errorf("binding %s: %w", pos.anchor, err)
		}
	}
	a, other := b.Bindings["S1-07a"], b.Bindings["S1-07b"]
	if a.Chapter != other.Chapter || a.StopMS == other.StopMS {
		return errors.New("the two episode seven bindings must share a chapter and have distinct stops")
	}
	return nil
}

func (b reviewedBinding) validateCut(c cut, synthetic map[string]cut, cardIDs map[string]bool) error {
	wantSource := "/work/" + b.WorkSlug + "/chapter/" + b.Chapter + "#passage-" + b.Scene
	if b.Source != wantSource {
		return errors.New("source must use the reviewed work, chapter, and passage anchor")
	}
	if err := validateLabCut(c, b.Scene, b.Chapter, b.Source); err != nil {
		return err
	}
	if b.Character != c.Scene.Character || b.CharacterName != c.Scene.CharacterName || b.ReaderIdentity != c.Scene.ReaderIdentity || !slices.Equal(b.RoleKnowledge, c.Scene.Knowledge) {
		return errors.New("scene character, reader identity, or role knowledge differs from the review")
	}
	if c.Scene.UnlockTurns != 0 || len(c.Scene.MoodPortraits) != 0 {
		return errors.New("reviewed cuts cannot include unlocks or portrait assets")
	}
	if len(c.Cards) == 0 || len(b.Cards) != len(c.Cards) {
		return errors.New("cut requires a complete reviewed card inventory")
	}
	for _, original := range synthetic {
		if copiedSyntheticCut(c, original) {
			return errors.New("synthetic cut cannot be rebound as reviewed material")
		}
	}
	for _, card := range c.Cards {
		reviewed := b.Cards[card.ID]
		if !reviewedSlug(card.ID) || cardIDs[card.ID] || reviewed.Kind != card.Kind || reviewed.Knowledge == nil || *reviewed.Knowledge != card.Knowledge {
			return errors.New("card ID, type, or awareness is missing from, duplicated in, or differs from the review")
		}
		cardIDs[card.ID] = true
	}
	return nil
}

func reviewedSlug(value string) bool {
	return roleplay.ValidSlug(value) && !strings.Contains(value, "fixture")
}

func copiedSyntheticCut(c, original cut) bool {
	if c.Scene.ID == original.Scene.ID || slices.Equal(c.Facts, original.Facts) ||
		(c.Scene.Prompt == original.Scene.Prompt && c.Scene.Opening == original.Scene.Opening && c.Scene.Situation == original.Scene.Situation) {
		return true
	}
	for _, card := range c.Cards {
		if slices.ContainsFunc(original.Cards, func(h hint) bool { return h.ID == card.ID }) {
			return true
		}
	}
	return false
}
