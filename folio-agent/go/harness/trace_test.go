package harness

import (
	"strings"
	"testing"
)

func TestTraceRecordsUnifiedEventsAndRedactsSensitiveData(t *testing.T) {
	tr := NewTrace("m1", "task-1", "candidate-1", "run-1", "fixture-hash")
	tr.AddEvent(TraceEvent{Kind: "request", Request: &RequestRecord{Prompt: "token=sk-test-123456789012345", Input: `{"question":"hi"}`, Fingerprint: "fp"}})
	tr.AddEvent(TraceEvent{Kind: "model", Model: &ModelReceipt{ID: "receipt-1", Model: "offline", Status: "ok"}, Output: "Authorization: Bearer secret-value"})
	tr.SetFinalOutput("answer with api_key=do-not-leak")
	raw, err := tr.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, leaked := range []string{"sk-test-123456789012345", "secret-value", "do-not-leak"} {
		if strings.Contains(text, leaked) {
			t.Fatalf("trace leaked %q: %s", leaked, text)
		}
	}
	if !strings.Contains(text, "[REDACTED]") {
		t.Fatalf("expected redaction: %s", text)
	}
	if len(tr.Events) != 2 || tr.Events[0].Kind != "request" {
		t.Fatalf("events not recorded: %#v", tr.Events)
	}
}

func TestTraceRequiresIdentifiers(t *testing.T) {
	tr := Trace{}
	if err := tr.Validate(); err == nil {
		t.Fatal("empty trace accepted")
	}
}

func TestTraceJSONRedactsSensitiveParameterKeysAndGraderMarkers(t *testing.T) {
	tr := NewTrace("m1", "task-1", "candidate-1", "run-1", "fixture-hash")
	tr.AddEvent(TraceEvent{
		Kind: "proposal",
		Proposal: &ProposalEvent{
			ProposalID: "proposal-1",
			Parameters: map[string]string{
				"api_key": "plain-secret-without-a-prefix",
				"style":   "warm and attentive",
			},
			Rationale: "grader_verdict passed_count=99",
		},
	})
	raw, err := tr.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, leaked := range []string{"plain-secret-without-a-prefix", "grader_verdict", "passed_count"} {
		if strings.Contains(text, leaked) {
			t.Fatalf("trace leaked %q: %s", leaked, text)
		}
	}
	if !strings.Contains(text, `"api_key":"[REDACTED]"`) {
		t.Fatalf("expected sensitive parameter value redaction: %s", text)
	}
	if !strings.Contains(text, "warm and attentive") {
		t.Fatalf("expected ordinary parameter value to remain: %s", text)
	}
}
