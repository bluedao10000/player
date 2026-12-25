package harness

import (
	"encoding/json"
	"strings"
	"testing"
)

func validManifest() Manifest {
	return Manifest{
		SchemaVersion: "folio-harness/v1",
		ID:            "run-001",
		Parent:        "baseline-000",
		TaskFamily:    "role-dialogue",
		PromptBundle:  BundleRef{ID: "prompt-main", Version: "1", SHA256: strings.Repeat("a", 64)},
		PolicyBundle:  BundleRef{ID: "policy-main", Version: "1", SHA256: strings.Repeat("b", 64)},
		Runtime:       RuntimeLock{Language: "go", Version: "1.25", Model: "offline-fixture", Offline: true},
		EvalSuite:     SuiteRef{ID: "role-v1", Version: "1"},
		Seed:          7,
		Holdout:       HoldoutRef{FixtureSet: "role-dialogue-v1", IDs: []string{"H1"}},
		Budget:        Budget{MaxCases: 20, MaxTokens: 10000, TimeoutSeconds: 180},
		Candidate:     CandidateConfig{PromptVersion: "prompt-main", Strategy: "baseline"},
	}
}

func TestManifestValidateAndHash(t *testing.T) {
	m := validManifest()
	if err := m.Validate(); err != nil {
		t.Fatal(err)
	}
	if m.Hash() == "" {
		t.Fatal("expected manifest hash")
	}
	m.HashSHA256 = m.Hash()
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeManifest(raw)
	if err != nil {
		t.Fatal(err)
	}
	if got.HashSHA256 != m.HashSHA256 {
		t.Fatalf("hash = %q", got.HashSHA256)
	}
}

func TestManifestRejectsUnknownAndMutableConfig(t *testing.T) {
	m := validManifest()
	raw, _ := json.Marshal(m)
	raw = append(raw[:len(raw)-1], []byte(`,"verifier":"changed"}`)...)
	if _, err := DecodeManifest(raw); err == nil {
		t.Fatal("unknown verifier was accepted")
	}
	m.Candidate.Strategy = ""
	if err := m.Validate(); err == nil {
		t.Fatal("empty strategy was accepted")
	}
	m = validManifest()
	m.Runtime.Offline = false
	if err := m.Validate(); err == nil {
		t.Fatal("online runtime was accepted")
	}
	m = validManifest()
	m.Budget.MaxProposals = -1
	if err := m.Validate(); err == nil {
		t.Fatal("negative maxProposals was accepted")
	}
	m = validManifest()
	m.ProposeCompose = &ProposeComposeSpec{Mode: "invalid-mode"}
	if err := m.Validate(); err == nil {
		t.Fatal("invalid proposeCompose mode was accepted")
	}
	m = validManifest()
	m.ProposeCompose = &ProposeComposeSpec{Metrics: []string{"unknownMetric"}}
	if err := m.Validate(); err == nil {
		t.Fatal("unknown metric dimension was accepted")
	}
	m = validManifest()
	m.Budget.MaxProposals = 2
	m.Budget.MaxComposes = 1
	if _, err := ResolveGeneratorConfig(m, GeneratorConfig{MaxProposals: 3}); err == nil {
		t.Fatal("config exceeding manifest maxProposals was accepted")
	}
	if _, err := ResolveGeneratorConfig(m, GeneratorConfig{MaxTokens: m.Budget.MaxTokens + 1}); err == nil {
		t.Fatal("config exceeding manifest maxTokens was accepted")
	}
}
