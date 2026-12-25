package harness

import (
	"context"
	"os"
	"testing"
)

func TestEvaluateABRunsTrainingAndHoldoutWithIsolatedCandidateConfig(t *testing.T) {
	manifestRaw, err := os.ReadFile("../../evals/harness/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := DecodeManifest(manifestRaw)
	if err != nil {
		t.Fatal(err)
	}
	manifest.Candidate.Strategy = "candidate"
	manifest.HashSHA256 = ""
	fixtureRaw, err := os.ReadFile("../../evals/harness/role-dialogue.json")
	if err != nil {
		t.Fatal(err)
	}
	set, err := DecodeFixtureSet(fixtureRaw)
	if err != nil {
		t.Fatal(err)
	}
	holdoutBefore := string(set.Holdout[0].Payload)
	var calls []string
	runner := CandidateRunnerFunc(func(_ context.Context, config CandidateConfig, fixture Fixture) (Trace, error) {
		calls = append(calls, config.Strategy+":"+fixture.ID)
		fixture.Payload[0] = 'X'
		trace := NewTrace(manifest.ID, fixture.ID, config.Strategy, config.Strategy+"/"+fixture.ID, fixture.HashSHA256)
		trace.RequestFingerprint = RequestFingerprint(fixture.Payload)
		return trace, nil
	})
	result, err := EvaluateAB(context.Background(), manifest, set, runner, runner)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Baseline.Cases) != 2 || len(result.Candidate.Cases) != 2 {
		t.Fatalf("cases = %d/%d", len(result.Baseline.Cases), len(result.Candidate.Cases))
	}
	if result.Baseline.Summary.HoldoutTotal != 1 || result.Candidate.Summary.HoldoutTotal != 1 {
		t.Fatalf("holdout summary = %+v / %+v", result.Baseline.Summary, result.Candidate.Summary)
	}
	if result.Candidate.Cases[1].Trace.CandidateID != manifest.Candidate.Strategy {
		t.Fatalf("candidate trace = %+v", result.Candidate.Cases[1].Trace)
	}
	if string(set.Holdout[0].Payload) != holdoutBefore {
		t.Fatal("candidate mutated fixed holdout")
	}
	if len(calls) != 4 || calls[0] != "baseline:R1" || calls[1] != "baseline:H1" || calls[2] != "candidate:R1" || calls[3] != "candidate:H1" {
		t.Fatalf("unexpected calls: %v", calls)
	}
}

func TestEvaluateABRejectsMismatchedHoldoutSet(t *testing.T) {
	m := validManifest()
	m.Holdout.FixtureSet = "other"
	set := FixtureSet{SchemaVersion: "folio-harness-fixtures/v1", ID: "set", TaskFamily: "role-dialogue", Fixtures: []Fixture{{ID: "T", TaskFamily: "role-dialogue", Payload: []byte(`{"x":1}`), HashSHA256: HashJSON([]byte(`{"x":1}`))}}, Holdout: []Fixture{{ID: "H", TaskFamily: "role-dialogue", Payload: []byte(`{"x":2}`), HashSHA256: HashJSON([]byte(`{"x":2}`))}}}
	if _, err := EvaluateAB(context.Background(), m, set, CandidateRunnerFunc(func(context.Context, CandidateConfig, Fixture) (Trace, error) { return Trace{}, nil }), CandidateRunnerFunc(func(context.Context, CandidateConfig, Fixture) (Trace, error) { return Trace{}, nil })); err == nil {
		t.Fatal("mismatched holdout set was accepted")
	}
}

func TestEvaluateABRecordsCandidateErrorsAndKeepsTraceValid(t *testing.T) {
	m := validManifest()
	m.Holdout.IDs = []string{"H"}
	set := FixtureSet{SchemaVersion: "folio-harness-fixtures/v1", ID: m.Holdout.FixtureSet, TaskFamily: "role-dialogue", Fixtures: []Fixture{{ID: "T", TaskFamily: "role-dialogue", Payload: []byte(`{"x":1}`), HashSHA256: HashJSON([]byte(`{"x":1}`))}}, Holdout: []Fixture{{ID: "H", TaskFamily: "role-dialogue", Payload: []byte(`{"x":2}`), HashSHA256: HashJSON([]byte(`{"x":2}`))}}}
	runner := CandidateRunnerFunc(func(_ context.Context, _ CandidateConfig, fixture Fixture) (Trace, error) {
		if fixture.ID == "H" {
			return Trace{}, context.DeadlineExceeded
		}
		return NewTrace(m.ID, fixture.ID, "candidate", "run/"+fixture.ID, fixture.HashSHA256), nil
	})
	result, err := EvaluateAB(context.Background(), m, set, runner, runner)
	if err != nil {
		t.Fatal(err)
	}
	if result.Candidate.Summary.Errors != 1 || result.Candidate.Summary.HoldoutErrors != 1 {
		t.Fatalf("summary = %+v", result.Candidate.Summary)
	}
	if result.Candidate.Cases[1].Error == "" {
		t.Fatal("missing candidate error")
	}
	if err := result.Candidate.Cases[1].Trace.Validate(); err != nil {
		t.Fatal(err)
	}
}
