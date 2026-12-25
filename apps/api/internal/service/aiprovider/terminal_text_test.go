package aiprovider

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"folio.local/apps/api/internal/service/modelusage"
)

func TestResponseCompletedPreservesReaderText(t *testing.T) {
	msg := func(role, value string) map[string]any {
		return map[string]any{"type": "message", "status": "completed", "role": role,
			"content": []any{map[string]any{"type": "output_text", "text": value}}}
	}
	final := "两条线最后在教堂交锋。"
	for _, tc := range []struct {
		name, prefix, want string
		output             []any
		bad                bool
	}{
		{"terminal-only", "", final, []any{msg("assistant", final)}, false},
		{"missing-last-delta", "两条线", final, []any{msg("assistant", final)}, false},
		{"all-deltas-already-displayed", final, final, []any{msg("assistant", final)}, false},
		{"mismatched-checkpoint", "另一段", "另一段", []any{msg("assistant", final)}, true},
		{"no-reader-text", "", "", []any{map[string]any{"type": "reasoning", "summary": []any{map[string]any{"text": "private sample"}}}, msg("user", "user sample")}, true},
		{"no-tools-or-reasoning-in-answer", "", final, []any{map[string]any{"type": "function_call", "arguments": "private sample"}, msg("assistant", final)}, false},
		{"incomplete-item", "", "", []any{map[string]any{"type": "message", "role": "assistant", "status": "incomplete",
			"content": []any{map[string]any{"type": "output_text", "text": final}}}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server, transport := testStreamServer(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				emit := func(frame any) {
					raw, _ := json.Marshal(frame)
					_, _ = w.Write([]byte("data: " + string(raw) + "\n\n"))
				}
				if tc.prefix != "" {
					emit(map[string]any{"type": "response.output_text.delta", "delta": tc.prefix})
				}
				emit(map[string]any{"type": "response.completed", "response": map[string]any{"status": "completed",
					"output": tc.output, "usage": map[string]int{"output_tokens": 10}}})
			})
			t.Setenv("STREAM_FIXTURE_ALLOW_PRIVATE_HTTP", "1")
			client := streamFixture(t, server.URL, "responses", "low", "")
			var receipt modelusage.Event
			client.Record = func(_ context.Context, e modelusage.Event) error { receipt = e; return nil }
			var got strings.Builder
			err := client.streamWithClient(context.Background(), transport, "", "", func(s string) error { got.WriteString(s); return nil })
			if tc.bad {
				requireStreamCode(t, err, "invalid_model_stream")
			} else if err != nil {
				t.Fatal(err)
			}
			if got.String() != tc.want || !strings.Contains(string(receipt.Usage), "output_tokens") {
				t.Fatalf("delivered %q, usage %s", got.String(), receipt.Usage)
			}
		})
	}
}
