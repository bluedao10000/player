package harness

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
)

type Fixture struct {
	ID         string          `json:"id"`
	TaskFamily string          `json:"taskFamily"`
	Payload    json.RawMessage `json:"payload"`
	HashSHA256 string          `json:"hashSha256"`
}
type FixtureSet struct {
	SchemaVersion string    `json:"schemaVersion"`
	ID            string    `json:"id"`
	TaskFamily    string    `json:"taskFamily"`
	Fixtures      []Fixture `json:"fixtures"`
	Holdout       []Fixture `json:"holdout"`
}

func ValidateFixtureSet(set FixtureSet) error { return set.Validate() }

func HashJSON(raw []byte) string {
	var value any
	if json.Unmarshal(raw, &value) == nil {
		raw, _ = json.Marshal(value)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
func RequestFingerprint(raw []byte) string { return HashJSON(raw) }
func (f Fixture) Validate(family string) error {
	if strings.TrimSpace(f.ID) == "" || f.TaskFamily != family || len(f.Payload) == 0 {
		return errors.New("fixture: invalid identity or payload")
	}
	if !json.Valid(f.Payload) {
		return fmt.Errorf("fixture %s: payload is not valid JSON", f.ID)
	}
	if !strings.EqualFold(f.HashSHA256, HashJSON(f.Payload)) {
		return fmt.Errorf("fixture %s: hash mismatch", f.ID)
	}
	return nil
}
func (s FixtureSet) Validate() error {
	if s.SchemaVersion != "folio-harness-fixtures/v1" || strings.TrimSpace(s.ID) == "" || strings.TrimSpace(s.TaskFamily) == "" {
		return errors.New("fixture set: invalid schema or identity")
	}
	if len(s.Fixtures) == 0 || len(s.Holdout) == 0 {
		return errors.New("fixture set: fixtures and holdout are required")
	}
	seen := map[string]bool{}
	for _, group := range [][]Fixture{s.Fixtures, s.Holdout} {
		for _, f := range group {
			if seen[f.ID] {
				return fmt.Errorf("fixture set: duplicate id %s", f.ID)
			}
			seen[f.ID] = true
			if err := f.Validate(s.TaskFamily); err != nil {
				return err
			}
		}
	}
	return nil
}
func DecodeFixtureSet(raw []byte) (FixtureSet, error) {
	var s FixtureSet
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&s); err != nil {
		return s, fmt.Errorf("fixture set: %w", err)
	}
	var extra any
	if err := d.Decode(&extra); err != io.EOF {
		if err == nil {
			return s, errors.New("fixture set: trailing data")
		}
		return s, fmt.Errorf("fixture set: trailing data: %w", err)
	}
	if err := s.Validate(); err != nil {
		return s, err
	}
	return s, nil
}

// HoldoutFixtures returns copies so candidate code cannot mutate the held-out set.
func (s FixtureSet) HoldoutFixtures() []Fixture {
	out := slices.Clone(s.Holdout)
	for i := range out {
		out[i].Payload = slices.Clone(out[i].Payload)
	}
	return out
}
func (s FixtureSet) Fixture(id string) (Fixture, bool) {
	for _, f := range s.Fixtures {
		if f.ID == id {
			f.Payload = slices.Clone(f.Payload)
			return f, true
		}
	}
	return Fixture{}, false
}
