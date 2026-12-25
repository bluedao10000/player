package reader

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio.local/apps/agent/roleplay"
)

func TestHarnessCanaryFileFailSafeAndBucketing(t *testing.T) {
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	future := now.Add(2 * time.Hour).Format(time.RFC3339)
	past := now.Add(-1 * time.Minute).Format(time.RFC3339)

	t.Run("disabled by default when env unset", func(t *testing.T) {
		t.Setenv(harnessReleaseFileEnv, "")
		if _, ok := resolveHarnessCanary(harnessFamilyRoleplay, "m1", "sess-1"); ok {
			t.Fatal("expected canary disabled when FOLIO_HARNESS_RELEASE_FILE is unset")
		}
	})

	t.Run("missing, expired, corrupted, invalid family, or model mismatch fall back to baseline", func(t *testing.T) {
		dir := t.TempDir()
		if _, ok := resolveHarnessCanaryFromFile(filepath.Join(dir, "missing.json"), harnessFamilyRoleplay, "m1", "sess-1", now); ok {
			t.Fatal("expected missing file to fall back to baseline")
		}

		cases := []struct {
			name string
			body string
		}{
			{"corrupted", `{not-json`},
			{"expired", fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun-1","canaryPercent":100,"model":"m1","suffix":"\n\n[s]"}]}`, past)},
			{"invalid family", fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"other","runId":"srun-1","canaryPercent":100,"model":"m1","suffix":"\n\n[s]"}]}`, future)},
			{"duplicate family", fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun-1","canaryPercent":50,"model":"m1","suffix":"a"},{"taskFamily":"role-dialogue","runId":"srun-2","canaryPercent":50,"model":"m1","suffix":"b"}]}`, future)},
			{"invalid percent", fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun-1","canaryPercent":101,"model":"m1","suffix":"a"}]}`, future)},
			{"unsafe runId", fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun 1\nfake","canaryPercent":100,"model":"m1","suffix":"a"}]}`, future)},
			{"zero percent", fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun-1","canaryPercent":0,"model":"m1","suffix":"a"}]}`, future)},
		}
		for _, tc := range cases {
			p := filepath.Join(dir, strings.ReplaceAll(tc.name, " ", "_")+".json")
			if err := os.WriteFile(p, []byte(tc.body), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, ok := resolveHarnessCanaryFromFile(p, harnessFamilyRoleplay, "m1", "sess-1", now); ok {
				t.Fatalf("case %q: expected fallback to baseline", tc.name)
			}
		}

		validPath := filepath.Join(dir, "valid.json")
		validJSON := fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun-abc","canaryPercent":100,"model":"model-a","suffix":"\n\n[Harness Candidate Configuration]\n- tone: warm"}]}`, future)
		if err := os.WriteFile(validPath, []byte(validJSON), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, ok := resolveHarnessCanaryFromFile(validPath, harnessFamilyRoleplay, "model-b", "sess-1", now); ok {
			t.Fatal("expected model mismatch to fall back to baseline")
		}
	})

	t.Run("stable session bucketing and verbatim suffix append", func(t *testing.T) {
		dir := t.TempDir()
		suffix := "\n\n[Harness Candidate Configuration]\n- voice_cadence: gentle"
		p := filepath.Join(dir, "release.json")
		body := fmt.Sprintf(`{"expiresAt":%q,"releases":[{"taskFamily":"role-dialogue","runId":"srun-r1","canaryPercent":25,"model":"m1","suffix":%q},{"taskFamily":"story-qa","runId":"srun-s1","canaryPercent":100,"model":"m2","suffix":%q}]}`, future, suffix, suffix)
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}

		// Deterministic per session ID.
		hits := 0
		for i := 0; i < 200; i++ {
			sid := fmt.Sprintf("session-%03d", i)
			m1, ok1 := resolveHarnessCanaryFromFile(p, harnessFamilyRoleplay, "m1", sid, now)
			m2, ok2 := resolveHarnessCanaryFromFile(p, harnessFamilyRoleplay, "m1", sid, now)
			if ok1 != ok2 || m1 != m2 {
				t.Fatalf("bucketing not deterministic for %s", sid)
			}
			if ok1 {
				hits++
				if m1.Suffix != suffix || m1.RunID != "srun-r1" {
					t.Fatalf("unexpected roleplay match: %+v", m1)
				}
			}
		}
		if hits == 0 || hits == 200 {
			t.Fatalf("expected partial bucketing for 25%%, got %d/200 hits", hits)
		}

		storyMatch, ok := resolveHarnessCanaryFromFile(p, harnessFamilyStoryQA, "m2", "any-session", now)
		if !ok || storyMatch.RunID != "srun-s1" || storyMatch.Suffix != suffix {
			t.Fatalf("expected story-qa 100%% match, got ok=%t match=%+v", ok, storyMatch)
		}
	})
}

type stubStreamModel struct {
	gotPrompt string
	gotInput  string
}

func (s *stubStreamModel) Stream(_ context.Context, prompt, input string, yield func(string) error) error {
	s.gotPrompt = prompt
	s.gotInput = input
	return yield("ok")
}

func TestHarnessCanaryModelWrappersAndStructuredLog(t *testing.T) {
	suffix := "\n\n[Harness Candidate Configuration]\n- empathy: high"

	var gotRoleInst, gotRolePrompt string
	baseRole := roleplay.ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		gotRoleInst = instructions
		gotRolePrompt = prompt
		return "reply", nil
	})
	wrappedRole := wrapRoleplayCanaryModel(baseRole, suffix)
	if out, err := wrappedRole.Roleplay(context.Background(), "BASE_SYS", "USER_INPUT"); err != nil || out != "reply" {
		t.Fatalf("unexpected wrapped roleplay result: out=%q err=%v", out, err)
	}
	if gotRoleInst != "BASE_SYS"+suffix || gotRolePrompt != "USER_INPUT" {
		t.Fatalf("roleplay wrapper altered prompt unexpectedly: inst=%q prompt=%q", gotRoleInst, gotRolePrompt)
	}

	baseStream := &stubStreamModel{}
	wrappedStream := harnessSuffixStreamModel{base: baseStream, suffix: suffix}
	var streamed string
	if err := wrappedStream.Stream(context.Background(), "STORY_SYS", "STORY_IN", func(d string) error {
		streamed += d
		return nil
	}); err != nil || streamed != "ok" {
		t.Fatalf("unexpected wrapped stream result: streamed=%q err=%v", streamed, err)
	}
	if baseStream.gotPrompt != "STORY_SYS"+suffix || baseStream.gotInput != "STORY_IN" {
		t.Fatalf("stream wrapper altered prompt unexpectedly: prompt=%q input=%q", baseStream.gotPrompt, baseStream.gotInput)
	}

	var lines []string
	origLogf := harnessTurnLogf
	harnessTurnLogf = func(format string, args ...any) {
		lines = append(lines, fmt.Sprintf(format, args...))
	}
	t.Cleanup(func() { harnessTurnLogf = origLogf })

	emitHarnessTurnLog(harnessCanaryMatch{TaskFamily: harnessFamilyRoleplay, RunID: "srun-123"}, classifyHarnessOutcome(context.Background(), nil, ""))
	emitHarnessTurnLog(harnessCanaryMatch{TaskFamily: harnessFamilyRoleplay, RunID: "srun-123"}, classifyHarnessOutcome(context.Background(), errors.New("boom"), ""))
	emitHarnessTurnLog(harnessCanaryMatch{TaskFamily: harnessFamilyStoryQA, RunID: "srun-456"}, classifyHarnessOutcome(context.Background(), context.DeadlineExceeded, ""))
	emitHarnessTurnLog(harnessCanaryMatch{TaskFamily: harnessFamilyStoryQA, RunID: "srun-456"}, classifyHarnessOutcome(context.Background(), errors.New("gateway"), "upstream_timeout"))

	want := []string{
		"harness_turn family=role-dialogue run=srun-123 outcome=ok",
		"harness_turn family=role-dialogue run=srun-123 outcome=error",
		"harness_turn family=story-qa run=srun-456 outcome=timeout",
		"harness_turn family=story-qa run=srun-456 outcome=timeout",
	}
	if len(lines) != len(want) {
		t.Fatalf("expected %d log lines, got %d: %v", len(want), len(lines), lines)
	}
	for i := range want {
		if lines[i] != want[i] {
			t.Fatalf("log line %d = %q, want %q", i, lines[i], want[i])
		}
	}
}
