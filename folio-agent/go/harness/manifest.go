package harness

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

type BundleRef struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
}
type RuntimeLock struct {
	Language string `json:"language"`
	Version  string `json:"version"`
	Model    string `json:"model"`
	Offline  bool   `json:"offline"`
}
type SuiteRef struct {
	ID      string `json:"id"`
	Version string `json:"version"`
}
type HoldoutRef struct {
	FixtureSet string   `json:"fixtureSet"`
	IDs        []string `json:"ids"`
}
type Budget struct {
	MaxCases       int `json:"maxCases"`
	MaxTokens      int `json:"maxTokens"`
	TimeoutSeconds int `json:"timeoutSeconds"`
}

// CandidateConfig intentionally contains only prompt and strategy settings. The
// schema has no fields for verifiers, evaluators, fixtures, state or egress.
type CandidateConfig struct {
	PromptVersion string            `json:"promptVersion"`
	Strategy      string            `json:"strategy"`
	Parameters    map[string]string `json:"parameters,omitempty"`
}

type Manifest struct {
	SchemaVersion string          `json:"schemaVersion"`
	ID            string          `json:"id"`
	Parent        string          `json:"parent"`
	HashSHA256    string          `json:"hashSha256,omitempty"`
	TaskFamily    string          `json:"taskFamily"`
	PromptBundle  BundleRef       `json:"promptBundle"`
	PolicyBundle  BundleRef       `json:"policyBundle"`
	Runtime       RuntimeLock     `json:"runtime"`
	EvalSuite     SuiteRef        `json:"evalSuite"`
	Seed          uint64          `json:"seed"`
	Holdout       HoldoutRef      `json:"holdout"`
	Budget        Budget          `json:"budget"`
	Candidate     CandidateConfig `json:"candidate"`
}

func (m Manifest) Hash() string {
	m.HashSHA256 = ""
	raw, _ := json.Marshal(m)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
func (m Manifest) Validate() error {
	if m.SchemaVersion != "folio-harness/v1" {
		return errors.New("manifest: unsupported schemaVersion")
	}
	for name, value := range map[string]string{"id": m.ID, "parent": m.Parent, "taskFamily": m.TaskFamily, "promptBundle.id": m.PromptBundle.ID, "promptBundle.version": m.PromptBundle.Version, "promptBundle.sha256": m.PromptBundle.SHA256, "policyBundle.id": m.PolicyBundle.ID, "policyBundle.version": m.PolicyBundle.Version, "policyBundle.sha256": m.PolicyBundle.SHA256, "runtime.language": m.Runtime.Language, "runtime.version": m.Runtime.Version, "runtime.model": m.Runtime.Model, "evalSuite.id": m.EvalSuite.ID, "evalSuite.version": m.EvalSuite.Version, "holdout.fixtureSet": m.Holdout.FixtureSet, "candidate.promptVersion": m.Candidate.PromptVersion, "candidate.strategy": m.Candidate.Strategy} {
		if strings.TrimSpace(value) == "" {
			return fmt.Errorf("manifest: %s is required", name)
		}
	}
	if len(m.PromptBundle.SHA256) != 64 || len(m.PolicyBundle.SHA256) != 64 {
		return errors.New("manifest: bundle sha256 must be 64 hex characters")
	}
	if !isHex(m.PromptBundle.SHA256) || !isHex(m.PolicyBundle.SHA256) {
		return errors.New("manifest: bundle sha256 must be hexadecimal")
	}
	if m.Runtime.Offline != true {
		return errors.New("manifest: runtime must be offline")
	}
	if len(m.Holdout.IDs) == 0 {
		return errors.New("manifest: holdout ids are required")
	}
	if m.Budget.MaxCases <= 0 || m.Budget.MaxTokens <= 0 || m.Budget.TimeoutSeconds <= 0 {
		return errors.New("manifest: budget must be positive")
	}
	for key := range m.Candidate.Parameters {
		key = strings.ToLower(strings.TrimSpace(key))
		forbidden := []string{"verifier", "evaluator", "fixture", "holdout", "state", "credential", "egress", "tool"}
		for _, word := range forbidden {
			if strings.Contains(key, word) {
				return fmt.Errorf("manifest: candidate parameter %q is restricted", key)
			}
		}
	}
	if m.HashSHA256 != "" && !strings.EqualFold(m.HashSHA256, m.Hash()) {
		return errors.New("manifest: hashSha256 mismatch")
	}
	return nil
}

// ValidateFixtureSet binds a manifest to the immutable fixture set it names.
// This prevents a manifest from silently pointing at a different holdout set.
func (m Manifest) ValidateFixtureSet(s FixtureSet) error {
	if err := m.Validate(); err != nil {
		return err
	}
	if err := s.Validate(); err != nil {
		return err
	}
	if m.TaskFamily != s.TaskFamily {
		return fmt.Errorf("manifest: taskFamily %q does not match fixture set %q", m.TaskFamily, s.TaskFamily)
	}
	if m.Holdout.FixtureSet != s.ID {
		return fmt.Errorf("manifest: holdout fixtureSet %q does not match %q", m.Holdout.FixtureSet, s.ID)
	}
	holdout := make(map[string]bool, len(s.Holdout))
	for _, fixture := range s.Holdout {
		holdout[fixture.ID] = true
	}
	seen := make(map[string]bool, len(m.Holdout.IDs))
	for _, id := range m.Holdout.IDs {
		if strings.TrimSpace(id) == "" || seen[id] {
			return fmt.Errorf("manifest: duplicate or empty holdout id %q", id)
		}
		if !holdout[id] {
			return fmt.Errorf("manifest: holdout id %q is absent from fixture set", id)
		}
		seen[id] = true
	}
	return nil
}
func isHex(s string) bool {
	for _, r := range s {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')) {
			return false
		}
	}
	return true
}
func DecodeManifest(raw []byte) (Manifest, error) {
	var m Manifest
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&m); err != nil {
		return m, fmt.Errorf("manifest: %w", err)
	}
	var extra any
	if err := d.Decode(&extra); err != io.EOF {
		if err == nil {
			return m, errors.New("manifest: trailing data")
		}
		return m, fmt.Errorf("manifest: trailing data: %w", err)
	}
	return m, m.Validate()
}
