package dialogueeval

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestChatAdapterReachesBothDialogueEntrypoints(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 is required for the Chat Completions adapter integration test")
	}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if strings.HasPrefix(key, "FOLIO_EVAL_") {
			t.Setenv(key, "")
			if err := os.Unsetenv(key); err != nil {
				t.Fatal(err)
			}
		}
	}
	const model = "mock-model-2026-01-01"
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Model    string `json:"model"`
			Stream   bool   `json:"stream"`
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" ||
			r.Header.Get("Authorization") != "Bearer fake-local-credential" ||
			json.NewDecoder(r.Body).Decode(&req) != nil ||
			req.Model != model || !req.Stream || len(req.Messages) != 2 ||
			req.Messages[0].Role != "system" || req.Messages[0].Content == "" || req.Messages[1].Role != "user" {
			t.Error("unexpected request from evaluation adapter")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var input struct {
			Reader   string
			Question string
		}
		if err := json.Unmarshal([]byte(req.Messages[1].Content), &input); err != nil {
			t.Error("adapter did not pass a structured dialogue input")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var content string
		switch {
		case input.Reader != "" && input.Question == "":
			content = `{"line":"先看看。","mood":"calm","cue":""}`
		case input.Reader == "" && input.Question != "":
			content = "这一幕可以慢慢看。"
		default:
			t.Error("unexpected reader fields in dialogue input")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		id := fmt.Sprintf("mock-%d", calls.Add(1))
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		event := func(choices []map[string]any, usage any) {
			frame, err := json.Marshal(map[string]any{
				"id": id, "model": model, "choices": choices, "usage": usage,
			})
			if err != nil {
				t.Error(err)
				return
			}
			fmt.Fprintf(w, "data: %s\n\n", frame)
		}
		event([]map[string]any{{"index": 0, "delta": map[string]string{"role": "assistant", "content": content}}}, nil)
		event([]map[string]any{{"index": 0, "delta": map[string]string{}, "finish_reason": "stop"}}, nil)
		event([]map[string]any{}, map[string]int{"prompt_tokens": 120, "completion_tokens": 16})
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()
	t.Setenv("FOLIO_EVAL_ENDPOINT", server.URL+"/v1/chat/completions")
	t.Setenv("FOLIO_EVAL_API_KEY", "fake-local-credential")
	t.Setenv("FOLIO_EVAL_MODEL", model)
	t.Setenv("FOLIO_EVAL_TEMPERATURE", "0")
	t.Setenv("FOLIO_EVAL_MAX_COMPLETION_TOKENS", "64")

	path, err := filepath.Abs(filepath.Join(fixtureDir, "chat_adapter.py"))
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	sampler := captureModel{Sample: commandSample(path)}
	for _, target := range []struct {
		id, answer string
	}{{"R01", "先看看。"}, {"Q01", "这一幕可以慢慢看。"}} {
		found := false
		for _, c := range fixture.Cases {
			if c.ID != target.id {
				continue
			}
			found = true
			question := c.Turns[0].Reader
			request := request{Mode: c.Mode, Anchor: c.Anchor, Variant: "A", Question: question, Cut: fixture.Cuts[c.Anchor]}
			row := captureRow{Mode: c.Mode, Question: question}
			if _, err := captureTurn(t.Context(), request, &sampler, &row, nil); err != nil {
				t.Fatalf("%s capture failed: %v", c.Mode, err)
			}
			receipt := row.Receipt
			if row.Answer != target.answer || row.ModelCalls != 1 || receipt == nil ||
				receipt.Model != model || receipt.InputTokens == nil || *receipt.InputTokens != 120 ||
				receipt.OutputTokens == nil || *receipt.OutputTokens != 16 || receipt.TTFTMS == nil ||
				*receipt.TTFTMS < 0 || receipt.SettingsSHA256 == "" {
				t.Fatalf("%s received an unexpected captured row: %+v", c.Mode, row)
			}
		}
		if !found {
			t.Fatalf("fixture lacks %s", target.id)
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("expected two model requests, got %d", calls.Load())
	}
}

func TestAdapterEnvironmentAndLegacyReceipt(t *testing.T) {
	var script strings.Builder
	script.WriteString("#!/bin/sh\n")
	for _, key := range []string{
		"FOLIO_DIALOGUE_SOURCE_DATABASE_URL", "FOLIO_DIALOGUE_OUTPUT",
		"KNOWLEDGE_TEST_DATABASE_URL", "DATABASE_URL",
		"PGPASSWORD", "PGUSER", "PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE",
		"PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "PGPASSFILE", "PGSSLKEY",
		"PGSSLCERT", "PGSSLROOTCERT", "PGOPTIONS",
	} {
		t.Setenv(key, "must-not-cross-the-adapter-boundary")
		fmt.Fprintf(&script, "[ \"${%s+x}\" = \"\" ] || exit 1\n", key)
	}
	t.Setenv("FOLIO_EVAL_MODEL", "expected-model")
	t.Setenv("LEGACY_ADAPTER_TOKEN", "expected-token")
	t.Setenv("PGP_TEST_MODE", "local")
	path := filepath.Join(t.TempDir(), "adapter")
	script.WriteString(`[ "$FOLIO_EVAL_MODEL" = expected-model ] || exit 1
[ "$LEGACY_ADAPTER_TOKEN" = expected-token ] || exit 1
[ "$PGP_TEST_MODE" = local ] || exit 1
printf '%s\n' '{"id":"sample","model":"old-adapter","text":"old receipt"}'
`)
	if err := os.WriteFile(path, []byte(script.String()), 0700); err != nil {
		t.Fatal(err)
	}
	receipt, err := commandSample(path)(t.Context(), "system", "{}")
	if err != nil || receipt.TTFTMS != nil || receipt.ID != "sample" {
		t.Fatalf("expected legacy receipt from filtered adapter environment, got %+v, %v", receipt, err)
	}
}

func TestAdapterRejectsNegativeTTFT(t *testing.T) {
	negative := int64(-1)
	if err := (modelReceipt{ID: "id", Model: "model", Text: "text", TTFTMS: &negative}).validate(); err == nil {
		t.Fatal("negative TTFT was accepted")
	}
}
