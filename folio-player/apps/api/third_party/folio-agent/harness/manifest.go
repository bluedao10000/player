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
	MaxProposals   int `json:"maxProposals,omitempty"`
	MaxComposes    int `json:"maxComposes,omitempty"`
}

// CandidateConfig intentionally contains only prompt, model, and strategy
// settings. The schema has no fields for verifiers, evaluators, fixtures, state
// or egress.
type CandidateConfig struct {
	PromptVersion string            `json:"promptVersion"`
	Strategy      string            `json:"strategy"`
	Model         string            `json:"model,omitempty"`
	Parameters    map[string]string `json:"parameters,omitempty"`
}

// ProposeComposeSpec configures optional manifest-driven offline generation
// settings. When omitted, existing P0/P1 manifests retain identical hashes.
type ProposeComposeSpec struct {
	Mode       string             `json:"mode,omitempty"`
	Dimensions []string           `json:"dimensions,omitempty"`
	Model      string             `json:"model,omitempty"`
	Strategy   string             `json:"strategy,omitempty"`
	Metrics    []string           `json:"metrics,omitempty"`
	Weights    map[string]float64 `json:"weights,omitempty"`
}

type Manifest struct {
	SchemaVersion  string              `json:"schemaVersion"`
	ID             string              `json:"id"`
	Parent         string              `json:"parent"`
	HashSHA256     string              `json:"hashSha256,omitempty"`
	TaskFamily     string              `json:"taskFamily"`
	PromptBundle   BundleRef           `json:"promptBundle"`
	PolicyBundle   BundleRef           `json:"policyBundle"`
	Runtime        RuntimeLock         `json:"runtime"`
	EvalSuite      SuiteRef            `json:"evalSuite"`
	Seed           uint64              `json:"seed"`
	Holdout        HoldoutRef          `json:"holdout"`
	Budget         Budget              `json:"budget"`
	Candidate      CandidateConfig     `json:"candidate"`
	ProposeCompose *ProposeComposeSpec `json:"proposeCompose,omitempty"`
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
	if m.Budget.MaxProposals < 0 || m.Budget.MaxComposes < 0 {
		return errors.New("manifest: budget proposal and compose limits cannot be negative")
	}
	if err := ValidateCandidateConfig(m.Candidate); err != nil {
		return fmt.Errorf("manifest: %w", err)
	}
	if m.ProposeCompose != nil {
		if err := m.ProposeCompose.Validate(); err != nil {
			return fmt.Errorf("manifest: %w", err)
		}
	}
	if m.HashSHA256 != "" && !strings.EqualFold(m.HashSHA256, m.Hash()) {
		return errors.New("manifest: hashSha256 mismatch")
	}
	return nil
}

// ValidateCandidateConfig enforces that candidate configurations stay on the
// editable prompt/model/strategy surface and never smuggle forbidden controls
// or grader verdicts into candidate prompts.
func ValidateCandidateConfig(c CandidateConfig) error {
	if strings.TrimSpace(c.PromptVersion) == "" {
		return errors.New("candidate.promptVersion is required")
	}
	if strings.TrimSpace(c.Strategy) == "" {
		return errors.New("candidate.strategy is required")
	}
	if err := AssertNoGraderVerdicts(c.PromptVersion); err != nil {
		return fmt.Errorf("candidate.promptVersion: %w", err)
	}
	if err := AssertNoGraderVerdicts(c.Strategy); err != nil {
		return fmt.Errorf("candidate.strategy: %w", err)
	}
	if err := AssertNoGraderVerdicts(c.Model); err != nil {
		return fmt.Errorf("candidate.model: %w", err)
	}
	forbidden := []string{"verifier", "evaluator", "fixture", "holdout", "state", "credential", "egress", "tool", "grader", "verdict"}
	for rawKey, value := range c.Parameters {
		key := strings.ToLower(strings.TrimSpace(rawKey))
		if key == "" {
			return errors.New("candidate parameter key cannot be empty")
		}
		if isSensitiveParameterKey(rawKey) {
			return fmt.Errorf("candidate parameter %q is a sensitive key", rawKey)
		}
		for _, word := range forbidden {
			if strings.Contains(key, word) {
				return fmt.Errorf("candidate parameter %q is restricted", key)
			}
		}
		if err := AssertNoGraderVerdicts(rawKey); err != nil {
			return fmt.Errorf("candidate parameter %q: %w", rawKey, err)
		}
		if err := AssertNoGraderVerdicts(value); err != nil {
			return fmt.Errorf("candidate parameter %q: %w", rawKey, err)
		}
	}
	return nil
}

var sensitiveKeyReplacer = strings.NewReplacer("_", "", "-", "", ".", "", " ", "")

func isSensitiveParameterKey(rawKey string) bool {
	collapsed := sensitiveKeyReplacer.Replace(strings.ToLower(strings.TrimSpace(rawKey)))
	if collapsed == "" {
		return false
	}
	for _, word := range []string{"apikey", "token", "secret", "password", "authorization", "cookie"} {
		if strings.Contains(collapsed, word) {
			return true
		}
	}
	return false
}

func (s ProposeComposeSpec) Validate() error {
	switch strings.ToLower(strings.TrimSpace(s.Mode)) {
	case "", "parallel", "sequential":
	default:
		return fmt.Errorf("proposeCompose.mode %q must be parallel or sequential", s.Mode)
	}
	seenDims := make(map[string]bool, len(s.Dimensions))
	for _, dim := range s.Dimensions {
		norm := strings.ToLower(strings.TrimSpace(dim))
		if norm == "" {
			return errors.New("proposeCompose.dimensions cannot contain empty values")
		}
		if seenDims[norm] {
			return fmt.Errorf("proposeCompose.dimensions contains duplicate %q", dim)
		}
		seenDims[norm] = true
	}
	seenMetrics := make(map[string]bool, len(s.Metrics))
	for _, m := range s.Metrics {
		canon, ok := NormalizeMetricName(m)
		if !ok {
			return fmt.Errorf("proposeCompose.metrics contains unknown dimension %q", m)
		}
		if seenMetrics[canon] {
			return fmt.Errorf("proposeCompose.metrics contains duplicate dimension %q", m)
		}
		seenMetrics[canon] = true
	}
	for name, weight := range s.Weights {
		if _, ok := NormalizeMetricName(name); !ok {
			return fmt.Errorf("proposeCompose.weights contains unknown dimension %q", name)
		}
		if !isFiniteNonNegative(weight) {
			return fmt.Errorf("proposeCompose.weights[%q] must be finite and non-negative", name)
		}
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
