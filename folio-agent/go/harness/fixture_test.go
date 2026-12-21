package harness

import (
	"encoding/json"
	"os"
	"testing"
)

func TestFixtureSetHashesAndProtectsHoldout(t *testing.T) {
	payload := json.RawMessage(`{"question":"hello"}`)
	f := Fixture{ID: "T1", TaskFamily: "role-dialogue", Payload: payload}
	f.HashSHA256 = HashJSON(payload)
	h := Fixture{ID: "H1", TaskFamily: "role-dialogue", Payload: json.RawMessage(`{"question":"holdout"}`)}
	h.HashSHA256 = HashJSON(h.Payload)
	set := FixtureSet{SchemaVersion: "folio-harness-fixtures/v1", ID: "role-v1", TaskFamily: "role-dialogue", Fixtures: []Fixture{f}, Holdout: []Fixture{h}}
	if err := set.Validate(); err != nil {
		t.Fatal(err)
	}
	got := set.HoldoutFixtures()
	got[0].Payload[2] = 'X'
	if string(set.Holdout[0].Payload) != `{"question":"holdout"}` {
		t.Fatal("holdout was mutable")
	}
	if got[0].HashSHA256 != h.HashSHA256 {
		t.Fatal("holdout hash changed")
	}
}

func TestFixtureSetRejectsHashMismatchAndUnknownFields(t *testing.T) {
	raw := []byte(`{"schemaVersion":"folio-harness-fixtures/v1","id":"x","taskFamily":"role-dialogue","fixtures":[{"id":"T1","taskFamily":"role-dialogue","payload":{"x":1},"hashSha256":"bad"}],"holdout":[]}`)
	if _, err := DecodeFixtureSet(raw); err == nil {
		t.Fatal("hash mismatch accepted")
	}
	raw = []byte(`{"schemaVersion":"folio-harness-fixtures/v1","id":"x","taskFamily":"role-dialogue","fixtures":[],"holdout":[],"candidate":true}`)
	if _, err := DecodeFixtureSet(raw); err == nil {
		t.Fatal("unknown field accepted")
	}
}

func TestCheckedInHarnessAssetsLoad(t *testing.T) {
	assets := []struct {
		manifest string
		fixture  string
	}{
		{"../../evals/harness/manifest.json", "../../evals/harness/role-dialogue.json"},
		{"../../evals/harness/story-qa-manifest.json", "../../evals/harness/story-qa.json"},
		{"../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json"},
		{"../../evals/harness/propose-compose-story-qa-manifest.json", "../../evals/harness/story-qa.json"},
	}
	for _, asset := range assets {
		manifestRaw, err := os.ReadFile(asset.manifest)
		if err != nil {
			t.Fatal(err)
		}
		manifest, err := DecodeManifest(manifestRaw)
		if err != nil {
			t.Fatalf("%s: %v", asset.manifest, err)
		}
		fixtureRaw, err := os.ReadFile(asset.fixture)
		if err != nil {
			t.Fatal(err)
		}
		set, err := DecodeFixtureSet(fixtureRaw)
		if err != nil {
			t.Fatalf("%s: %v", asset.fixture, err)
		}
		if err := manifest.ValidateFixtureSet(set); err != nil {
			t.Fatalf("%s and %s: %v", asset.manifest, asset.fixture, err)
		}
	}
}
