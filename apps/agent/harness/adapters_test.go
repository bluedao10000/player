package harness

import (
	"context"
	"os"
	"strings"
	"testing"

	"folio.local/apps/agent/exploration"
	"folio.local/apps/agent/roleplay"
)

type roleplayFake struct{}

func (roleplayFake) Roleplay(context.Context, string, string) (string, error) {
	return `{"mood":"warm","cue":"","line":"我在听。"}`, nil
}

type storyFake struct{}

func (storyFake) Stream(_ context.Context, _ string, _ string, yield func(string) error) error {
	return yield("这段回答有依据。〔c1〕\n[[FOLLOWUPS]]\n还想核对哪一处？")
}

func TestRoleplayAdapterOfflineReplay(t *testing.T) {
	got, err := (RoleplayAdapter{ManifestID: "m", CandidateID: "c", RunID: "sample-2", Model: roleplayFake{}, MetricsHook: func(RoleplayResult) QualityMetrics {
		return QualityMetrics{Voice: 0.9, Emotion: 0.8, Empathy: 1, CharacterConsistency: 0.95}
	}}).Run(context.Background(), RoleplayCase{ID: "R1", Scene: roleplay.Scene{CharacterName: "小满", Disposition: "温和", Situation: "隔音室", Goal: "陪伴"}, Questions: []string{"我有点难过"}, FixtureHash: "fh"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Turns) != 1 || got.Turns[0].Answer != "我在听。" {
		t.Fatalf("turns=%+v", got.Turns)
	}
	if len(got.Trace.Events) < 3 {
		t.Fatalf("trace events=%+v", got.Trace.Events)
	}
	if err := got.Trace.Validate(); err != nil {
		t.Fatal(err)
	}
	if got.Trace.RunID != "sample-2" || got.Trace.RequestFingerprint == "" || got.Trace.Metrics.Empathy != 1 {
		t.Fatalf("trace identity or quality metrics missing: %+v", got.Trace)
	}
}

func TestDecodeCasesRejectTamperedFixtures(t *testing.T) {
	fixture := Fixture{ID: "R1", TaskFamily: "role-dialogue", Payload: []byte(`{"questions":["hi"]}`), HashSHA256: "bad"}
	if _, err := DecodeRoleplayCase(fixture); err == nil {
		t.Fatal("tampered roleplay fixture was accepted")
	}
	fixture.TaskFamily = "story-qa"
	if _, err := DecodeStoryCase(fixture); err == nil {
		t.Fatal("tampered story fixture was accepted")
	}
}

func TestStoryAdapterOfflineReplayCapturesEvidenceAndFollowups(t *testing.T) {
	got, err := (StoryAdapter{ManifestID: "m", CandidateID: "c", Model: storyFake{}}).Run(context.Background(), StoryCase{ID: "S1", Work: "cowboy-bebop-tv", Title: "星际牛仔", Edition: "TV", Chapter: "one", Question: "有哪些伏笔？", Cards: []StoryCard{{ID: "p1", Text: "线索。"}}, FixtureHash: "fh"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got.Answer, "有依据") || len(got.FollowUps) != 1 || got.FollowUps[0] != "还想核对哪一处？" {
		t.Fatalf("result=%+v", got)
	}
	kinds := map[string]bool{}
	for _, e := range got.Trace.Events {
		kinds[e.Kind] = true
	}
	for _, k := range []string{"model", "tool", "parser", "verifier"} {
		if !kinds[k] {
			t.Fatalf("missing %s event: %+v", k, got.Trace.Events)
		}
	}
	if got.Metrics.CitationSafety != 1 {
		t.Fatalf("metrics=%+v", got.Metrics)
	}
	if _, ok := ExtractTraceMetrics(got.Trace)[MetricEvidence]; ok {
		t.Fatal("parser-only replay cannot establish factual support")
	}
}

var _ exploration.StreamModel = storyFake{}

func TestCheckedInFixturesCanFeedAdapters(t *testing.T) {
	roleRaw, err := os.ReadFile("../evals/harness/role-dialogue.json")
	if err != nil {
		t.Fatal(err)
	}
	roles, err := DecodeFixtureSet(roleRaw)
	if err != nil {
		t.Fatal(err)
	}
	roleCase, err := DecodeRoleplayCase(roles.Fixtures[0])
	if err != nil {
		t.Fatal(err)
	}
	if _, err := (RoleplayAdapter{ManifestID: "m", CandidateID: "c", Model: roleplayFake{}}).Run(context.Background(), roleCase); err != nil {
		t.Fatal(err)
	}

	storyRaw, err := os.ReadFile("../evals/harness/story-qa.json")
	if err != nil {
		t.Fatal(err)
	}
	stories, err := DecodeFixtureSet(storyRaw)
	if err != nil {
		t.Fatal(err)
	}
	storyCase, err := DecodeStoryCase(stories.Fixtures[0])
	if err != nil {
		t.Fatal(err)
	}
	if _, err := (StoryAdapter{ManifestID: "m", CandidateID: "c", Model: storyFake{}}).Run(context.Background(), storyCase); err != nil {
		t.Fatal(err)
	}
}
