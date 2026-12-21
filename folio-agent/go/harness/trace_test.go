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
