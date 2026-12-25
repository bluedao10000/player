package aiprovider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"folio.local/apps/api/internal/service/modelusage"
)

func TestCompanionConfigInheritance(t *testing.T) {
	keys := strings.Fields("EXPLORATION_MODEL_BASE_URL EXPLORATION_MODEL_MODEL EXPLORATION_MODEL_API EXPLORATION_MODEL_PROTOCOL EXPLORATION_MODEL_ACCOUNT EXPLORATION_MODEL_API_KEY EXPLORATION_MODEL_ALLOW_PRIVATE_HTTP EXPLORATION_MODEL_REASONING_EFFORT EXPLORATION_MODEL_TEMPERATURE CONTENT_AI_MODE CONTENT_AI_BASE_URL CONTENT_AI_PROVIDER CONTENT_AI_MODEL CONTENT_AI_PROTOCOL CONTENT_AI_API_KEY CONTENT_AI_ACCOUNT CONTENT_AI_ENABLE_THINKING CONTENT_AI_STREAM_TIMEOUT_SECONDS MAGPIE_BASE_URL MAGPIE_CONTENT_MODEL MAGPIE_ACCOUNT MAGPIE_API_KEY DEEPSEEK_API_KEY QIANWEN_API_KEY QIANWEN_TOKEN_PLAN_API_KEY RESEARCH_OPENAI_API_KEY OPENAI_API_KEY RESEARCH_MODEL")
	for _, k := range keys {
		t.Setenv(k, "")
	}
	cases := []struct {
		name                                           string
		env                                            map[string]string
		base, model, key, account, protocol, wantError string
	}{
		{"DeepSeek defaults", map[string]string{"DEEPSEEK_API_KEY": "ds"}, "https://api.deepseek.com", "deepseek-flash", "ds", "deepseek", "chat_completions", ""},
		{"Qianwen inferred from Token Plan key", map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw"}, "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1", "qwen3.8-flash", "qw", "qianwen-token-plan", "chat_completions", ""},
		{"Qianwen Token Plan defaults", map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_MODEL": "qwen4-max"}, "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1", "qwen4-max", "qw", "qianwen-token-plan", "chat_completions", ""},
		{"Magpie defaults", map[string]string{"CONTENT_AI_MODE": "magpie", "MAGPIE_CONTENT_MODEL": "codex/fixture"}, "http://127.0.0.1:3425/v1", "codex/fixture", "magpie", "magpie", "chat_completions", ""},
		{"Magpie Docker", map[string]string{"CONTENT_AI_MODE": "magpie", "MAGPIE_CONTENT_MODEL": "codex/fixture", "MAGPIE_BASE_URL": "http://host.docker.internal:3425/v1", "MAGPIE_ACCOUNT": "local"}, "http://host.docker.internal:3425/v1", "codex/fixture", "magpie", "local", "chat_completions", ""},
		{"remote Magpie", map[string]string{"CONTENT_AI_MODE": "magpie", "MAGPIE_CONTENT_MODEL": "codex/fixture", "MAGPIE_BASE_URL": "https://magpie.example/v1", "MAGPIE_API_KEY": "mp"}, "https://magpie.example/v1", "codex/fixture", "mp", "magpie", "chat_completions", ""},
		{"bad remote Magpie", map[string]string{"CONTENT_AI_MODE": "magpie", "MAGPIE_CONTENT_MODEL": "codex/fixture", "MAGPIE_BASE_URL": "http://gateway.example/v1"}, "", "", "", "", "", "MAGPIE_BASE_URL"},
		{"OpenAI research credential", map[string]string{"CONTENT_AI_PROVIDER": "openai", "OPENAI_API_KEY": "official", "RESEARCH_OPENAI_API_KEY": "preferred"}, "https://api.openai.com/v1", "gpt-4.1-mini", "preferred", "default", "responses", ""},
		{"compatible", map[string]string{"CONTENT_AI_PROVIDER": "openai-compatible", "CONTENT_AI_BASE_URL": "https://compat.example/v1/", "CONTENT_AI_API_KEY": "compat", "CONTENT_AI_MODEL": "fast"}, "https://compat.example/v1", "fast", "compat", "default", "chat_completions", ""},
		{"compatible inferred", map[string]string{"CONTENT_AI_BASE_URL": "https://compat.example/v1", "CONTENT_AI_API_KEY": "compat", "CONTENT_AI_MODEL": "fast"}, "https://compat.example/v1", "fast", "compat", "default", "responses", ""},
		{"compatible lacks own credential", map[string]string{"CONTENT_AI_BASE_URL": "https://compat.example/v1", "OPENAI_API_KEY": "official"}, "", "", "", "", "", "CONTENT_AI_API_KEY"},
		{"override", map[string]string{"CONTENT_AI_MODE": "magpie", "MAGPIE_API_KEY": "other-gateway", "EXPLORATION_MODEL_BASE_URL": "https://override.example/v1", "EXPLORATION_MODEL_MODEL": "override", "EXPLORATION_MODEL_API_KEY": "own", "EXPLORATION_MODEL_ACCOUNT": "dedicated"}, "https://override.example/v1", "override", "own", "dedicated", "responses", ""},
		{"partial override", map[string]string{"EXPLORATION_MODEL_MODEL": "override", "DEEPSEEK_API_KEY": "ds"}, "", "", "", "", "", "EXPLORATION_MODEL_BASE_URL"},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			for k, v := range tt.env {
				t.Setenv(k, v)
			}
			c, err := CompanionConfig()
			if tt.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantError) {
					t.Fatalf("err=%v", err)
				}
				return
			}
			if err != nil || c.Base != tt.base || c.Model != tt.model || c.key != tt.key || c.Account != tt.account || c.stream.protocol != tt.protocol {
				t.Fatalf("configuration fields did not match TS contract: %v", err)
			}
		})
	}
}

func TestCompanionQianwenSendsTokenPlanChatCompletions(t *testing.T) {
	requests := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		var request streamPayload
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/compatible-mode/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer qw" || request.Model != "qwen4-max" || !request.Stream || len(request.Messages) != 2 {
			t.Errorf("unexpected Qianwen request path=%s auth=%q model=%s stream=%v messages=%d", r.URL.Path, r.Header.Get("Authorization"), request.Model, request.Stream, len(request.Messages))
		}
		w.Header().Set("Content-Type", "text/event-stream")
		text := "千问剧情问答已接入"
		if requests == 2 {
			text = "千问角色对话已接入"
		}
		fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", text)
	}))
	defer upstream.Close()
	t.Setenv("CONTENT_AI_PROVIDER", "qianwen-token-plan")
	t.Setenv("CONTENT_AI_BASE_URL", upstream.URL+"/compatible-mode/v1")
	t.Setenv("CONTENT_AI_MODEL", "qwen4-max")
	t.Setenv("QIANWEN_TOKEN_PLAN_API_KEY", "qw")
	c, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"千问剧情问答已接入", "千问角色对话已接入"} {
		var text string
		if err = c.Stream(context.Background(), "系统", fmt.Sprintf("问题-%d", i), func(d string) error { text += d; return nil }); err != nil || text != want {
			t.Fatalf("stream=%s err=%v", text, err)
		}
	}
}

func TestCompanionMagpieSendsInheritedRoute(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request streamPayload
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer magpie" ||
			request.Model != "codex/fixture" || !request.Stream || len(request.Messages) != 2 {
			t.Error("unexpected Magpie request")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"追番\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	t.Setenv("CONTENT_AI_MODE", "magpie")
	t.Setenv("MAGPIE_BASE_URL", upstream.URL+"/v1")
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/fixture")
	c, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	var text string
	if err = c.Stream(context.Background(), "系统", "问题", func(d string) error { text += d; return nil }); err != nil || text != "追番" {
		t.Fatalf("stream=%s err=%v", text, err)
	}
}

func clearCompanionEnv(t *testing.T) {
	t.Helper()
	keys := strings.Fields("EXPLORATION_MODEL_BASE_URL EXPLORATION_MODEL_MODEL EXPLORATION_MODEL_API EXPLORATION_MODEL_PROTOCOL EXPLORATION_MODEL_ACCOUNT EXPLORATION_MODEL_API_KEY EXPLORATION_MODEL_ALLOW_PRIVATE_HTTP EXPLORATION_MODEL_REASONING_EFFORT EXPLORATION_MODEL_TEMPERATURE CONTENT_AI_MODE CONTENT_AI_BASE_URL CONTENT_AI_PROVIDER CONTENT_AI_MODEL CONTENT_AI_PROTOCOL CONTENT_AI_API_KEY CONTENT_AI_ACCOUNT CONTENT_AI_ENABLE_THINKING CONTENT_AI_STREAM_TIMEOUT_SECONDS MAGPIE_BASE_URL MAGPIE_CONTENT_MODEL MAGPIE_ACCOUNT MAGPIE_API_KEY DEEPSEEK_API_KEY QIANWEN_API_KEY QIANWEN_TOKEN_PLAN_API_KEY RESEARCH_OPENAI_API_KEY OPENAI_API_KEY RESEARCH_MODEL")
	for _, k := range keys {
		t.Setenv(k, "")
	}
}

func TestCompanionQianwenEnableThinkingAndTimeoutConfig(t *testing.T) {
	boolPtr := func(v bool) *bool { return &v }
	cases := []struct {
		name         string
		env          map[string]string
		wantThinking *bool
		wantTimeout  time.Duration
		wantError    string
	}{
		{
			name:         "default qwen3.8-flash inferred from key disables thinking with 75s timeout",
			env:          map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantThinking: boolPtr(false),
			wantTimeout:  75 * time.Second,
		},
		{
			name:         "qianwen alias default qwen3.8-flash",
			env:          map[string]string{"CONTENT_AI_PROVIDER": "qianwen", "QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantThinking: boolPtr(false),
			wantTimeout:  75 * time.Second,
		},
		{
			name:         "qwen alias default qwen3.8-flash",
			env:          map[string]string{"CONTENT_AI_PROVIDER": "qwen", "QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantThinking: boolPtr(false),
			wantTimeout:  75 * time.Second,
		},
		{
			name:         "other qwen model omits enable_thinking by default",
			env:          map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "CONTENT_AI_MODEL": "qwen4-max", "QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantThinking: nil,
			wantTimeout:  75 * time.Second,
		},
		{
			name:         "auto omits enable_thinking even on qwen3.8-flash",
			env:          map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "auto"},
			wantThinking: nil,
			wantTimeout:  75 * time.Second,
		},
		{
			name:         "true explicitly enables thinking",
			env:          map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "true"},
			wantThinking: boolPtr(true),
			wantTimeout:  75 * time.Second,
		},
		{
			name:         "false explicitly disables thinking on other model",
			env:          map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "CONTENT_AI_MODEL": "qwen4-max", "QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "false"},
			wantThinking: boolPtr(false),
			wantTimeout:  75 * time.Second,
		},
		{
			name:      "invalid CONTENT_AI_ENABLE_THINKING rejected",
			env:       map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "maybe"},
			wantError: "CONTENT_AI_ENABLE_THINKING",
		},
		{
			name:         "timeout lower bound 5s accepted",
			env:          map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_STREAM_TIMEOUT_SECONDS": "5"},
			wantThinking: boolPtr(false),
			wantTimeout:  5 * time.Second,
		},
		{
			name:         "timeout upper bound 120s accepted",
			env:          map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_STREAM_TIMEOUT_SECONDS": "120"},
			wantThinking: boolPtr(false),
			wantTimeout:  120 * time.Second,
		},
		{
			name:      "timeout below 5s rejected",
			env:       map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_STREAM_TIMEOUT_SECONDS": "4"},
			wantError: "CONTENT_AI_STREAM_TIMEOUT_SECONDS",
		},
		{
			name:      "timeout above 120s rejected",
			env:       map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_STREAM_TIMEOUT_SECONDS": "121"},
			wantError: "CONTENT_AI_STREAM_TIMEOUT_SECONDS",
		},
		{
			name:      "non-integer timeout rejected",
			env:       map[string]string{"QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_STREAM_TIMEOUT_SECONDS": "75s"},
			wantError: "CONTENT_AI_STREAM_TIMEOUT_SECONDS",
		},
		{
			name:         "qianwen responses protocol does not set enable_thinking or qwen timeout",
			env:          map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "CONTENT_AI_PROTOCOL": "responses", "QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantThinking: nil,
			wantTimeout:  0,
		},
		{
			name:         "deepseek unaffected and keeps default 45s client timeout",
			env:          map[string]string{"DEEPSEEK_API_KEY": "ds", "CONTENT_AI_ENABLE_THINKING": "false", "CONTENT_AI_STREAM_TIMEOUT_SECONDS": "90"},
			wantThinking: nil,
			wantTimeout:  0,
		},
	}

	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			clearCompanionEnv(t)
			for k, v := range tt.env {
				t.Setenv(k, v)
			}
			c, err := CompanionConfig()
			if tt.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantError) {
					t.Fatalf("err=%v want substring %q", err, tt.wantError)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if (c.stream.enableThinking == nil) != (tt.wantThinking == nil) || (tt.wantThinking != nil && *c.stream.enableThinking != *tt.wantThinking) {
				t.Fatalf("enableThinking=%v want=%v", c.stream.enableThinking, tt.wantThinking)
			}
			if c.stream.streamTimeout != tt.wantTimeout {
				t.Fatalf("streamTimeout=%v want=%v", c.stream.streamTimeout, tt.wantTimeout)
			}
		})
	}
}

func TestCompanionQianwenWirePayloadEnableThinking(t *testing.T) {
	cases := []struct {
		name        string
		env         map[string]string
		wantPresent bool
		wantValue   bool
		wantPath    string
	}{
		{
			name:        "qwen3.8-flash default sends enable_thinking false",
			env:         map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantPresent: true,
			wantValue:   false,
			wantPath:    "/compatible-mode/v1/chat/completions",
		},
		{
			name:        "qwen3.8-flash true sends enable_thinking true",
			env:         map[string]string{"CONTENT_AI_PROVIDER": "qwen", "QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "true"},
			wantPresent: true,
			wantValue:   true,
			wantPath:    "/compatible-mode/v1/chat/completions",
		},
		{
			name:        "qwen3.8-flash auto omits enable_thinking",
			env:         map[string]string{"CONTENT_AI_PROVIDER": "qianwen", "QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "auto"},
			wantPresent: false,
			wantPath:    "/compatible-mode/v1/chat/completions",
		},
		{
			name:        "unknown qwen model omits enable_thinking by default",
			env:         map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "CONTENT_AI_MODEL": "qwen-custom-preview", "QIANWEN_TOKEN_PLAN_API_KEY": "qw"},
			wantPresent: false,
			wantPath:    "/compatible-mode/v1/chat/completions",
		},
		{
			name:        "qianwen responses omits enable_thinking",
			env:         map[string]string{"CONTENT_AI_PROVIDER": "qianwen-token-plan", "CONTENT_AI_PROTOCOL": "responses", "QIANWEN_TOKEN_PLAN_API_KEY": "qw", "CONTENT_AI_ENABLE_THINKING": "false"},
			wantPresent: false,
			wantPath:    "/compatible-mode/v1/responses",
		},
		{
			name:        "openai-compatible omits enable_thinking",
			env:         map[string]string{"CONTENT_AI_PROVIDER": "openai-compatible", "CONTENT_AI_API_KEY": "k", "CONTENT_AI_MODEL": "qwen3.8-flash", "CONTENT_AI_ENABLE_THINKING": "false"},
			wantPresent: false,
			wantPath:    "/compatible-mode/v1/chat/completions",
		},
	}

	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			clearCompanionEnv(t)
			var gotBody map[string]any
			var gotPath string
			upstream, httpClient := testStreamServer(t, func(w http.ResponseWriter, r *http.Request) {
				gotPath = r.URL.Path
				if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
					t.Error(err)
				}
				w.Header().Set("Content-Type", "text/event-stream")
				if strings.HasSuffix(r.URL.Path, "/responses") {
					fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"r1\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"role\":\"assistant\",\"status\":\"completed\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}]}}\n\n")
					return
				}
				fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			})
			for k, v := range tt.env {
				t.Setenv(k, v)
			}
			t.Setenv("CONTENT_AI_BASE_URL", upstream.URL+"/compatible-mode/v1")

			c, err := CompanionConfig()
			if err != nil {
				t.Fatalf("CompanionConfig failed: %v", err)
			}
			var out string
			if err := c.streamWithTimeout(context.Background(), httpClient, "sys", "hi", func(d string) error { out += d; return nil }); err != nil || out != "ok" {
				t.Fatalf("stream out=%q err=%v", out, err)
			}
			if gotPath != tt.wantPath {
				t.Fatalf("path=%q want=%q", gotPath, tt.wantPath)
			}
			rawVal, present := gotBody["enable_thinking"]
			if present != tt.wantPresent {
				t.Fatalf("enable_thinking present=%v (val=%v) wantPresent=%v body=%v", present, rawVal, tt.wantPresent, gotBody)
			}
			if tt.wantPresent {
				b, ok := rawVal.(bool)
				if !ok || b != tt.wantValue {
					t.Fatalf("enable_thinking=%v want=%v", rawVal, tt.wantValue)
				}
			}
		})
	}
}

func TestQianwenStreamTimeoutCrossesBaseClientCeilingAndIsolatesConcurrency(t *testing.T) {
	upstream, baseClient := testStreamServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"前半\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(120 * time.Millisecond):
		}
		fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"后半\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		if flusher != nil {
			flusher.Flush()
		}
	})
	// Simulate the old 45s streamHTTP.Timeout ceiling with a short 55ms ceiling on baseClient.
	baseClient.Timeout = 55 * time.Millisecond

	defaultClient := Client{
		Base:   upstream.URL,
		Model:  "deepseek-flash",
		key:    "ds",
		stream: streamOptions{protocol: "chat_completions"},
	}
	qwenLong := Client{
		Base:   upstream.URL,
		Model:  "qwen3.8-flash",
		key:    "qw",
		stream: streamOptions{protocol: "chat_completions", streamTimeout: 350 * time.Millisecond},
	}
	qwenShort := Client{
		Base:   upstream.URL,
		Model:  "qwen3.8-flash",
		key:    "qw",
		stream: streamOptions{protocol: "chat_completions", streamTimeout: 40 * time.Millisecond},
	}

	// Verify concurrent isolation across default (55ms), qwenLong (350ms), and qwenShort (40ms) sharing baseClient.
	var wg sync.WaitGroup
	var defaultErr, longErr, shortErr error
	var longText string
	var longOutcomes []string
	var mu sync.Mutex
	qwenLong.Record = func(_ context.Context, ev modelusage.Event) error {
		mu.Lock()
		longOutcomes = append(longOutcomes, ev.Outcome)
		mu.Unlock()
		return nil
	}

	wg.Add(3)
	go func() {
		defer wg.Done()
		defaultErr = defaultClient.streamWithTimeout(context.Background(), baseClient, "sys", "hi", func(string) error { return nil })
	}()
	go func() {
		defer wg.Done()
		longErr = qwenLong.streamWithTimeout(context.Background(), baseClient, "sys", "hi", func(d string) error { longText += d; return nil })
	}()
	go func() {
		defer wg.Done()
		shortErr = qwenShort.streamWithTimeout(context.Background(), baseClient, "sys", "hi", func(string) error { return nil })
	}()
	wg.Wait()

	var se *StreamError
	if !errors.As(defaultErr, &se) || se.Code != "upstream_timeout" {
		t.Fatalf("expected default client to hit baseClient ceiling with upstream_timeout, got %v", defaultErr)
	}
	if longErr != nil || longText != "前半后半" {
		t.Fatalf("expected qwenLong to cross baseClient ceiling cleanly, got text=%q err=%v", longText, longErr)
	}
	if len(longOutcomes) != 2 || longOutcomes[0] != "started" || longOutcomes[1] != "ok" {
		t.Fatalf("expected usage recording [started ok], got %v", longOutcomes)
	}
	if !errors.As(shortErr, &se) || se.Code != "upstream_timeout" {
		t.Fatalf("expected qwenShort to fail with upstream_timeout at its own 40ms bound, got %v", shortErr)
	}
	if baseClient.Timeout != 55*time.Millisecond || streamHTTP.Timeout != 45*time.Second {
		t.Fatalf("global/base http.Client.Timeout mutated: base=%v streamHTTP=%v", baseClient.Timeout, streamHTTP.Timeout)
	}

	// Parent context cancellation returns context.Canceled (not upstream_timeout).
	cancelCtx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(30 * time.Millisecond)
		cancel()
	}()
	if err := qwenLong.streamWithTimeout(cancelCtx, baseClient, "sys", "hi", func(string) error { return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected parent cancel to return context.Canceled, got %v", err)
	}

	// Shorter parent context deadline (e.g. roleplay 35s parent ctx) still bounds qwenLong.
	parentCtx, parentCancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer parentCancel()
	err := qwenLong.streamWithTimeout(parentCtx, baseClient, "sys", "hi", func(string) error { return nil })
	if !errors.As(err, &se) || se.Code != "upstream_timeout" {
		t.Fatalf("expected shorter parent deadline to return upstream_timeout, got %v", err)
	}
}

func TestCompanionQianwenOfflineRequestAndIdentityUnaffected(t *testing.T) {
	var bodies []map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		bodies = append(bodies, body)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()

	clearCompanionEnv(t)
	t.Setenv("CONTENT_AI_PROVIDER", "qianwen-token-plan")
	t.Setenv("CONTENT_AI_BASE_URL", upstream.URL+"/compatible-mode/v1")
	t.Setenv("QIANWEN_TOKEN_PLAN_API_KEY", "qw")

	cDefault, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CONTENT_AI_ENABLE_THINKING", "true")
	cTrue, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CONTENT_AI_ENABLE_THINKING", "auto")
	cAuto, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	if cDefault.CompanionIdentity() != cTrue.CompanionIdentity() || cDefault.CompanionIdentity() != cAuto.CompanionIdentity() {
		t.Fatalf("online CONTENT_AI_ENABLE_THINKING changed offline CompanionIdentity: default=%q true=%q auto=%q", cDefault.CompanionIdentity(), cTrue.CompanionIdentity(), cAuto.CompanionIdentity())
	}

	if err := cDefault.Stream(context.Background(), "sys", "online-1", func(string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := cDefault.StreamOffline(context.Background(), "sys", "offline", func(string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := cDefault.Stream(context.Background(), "sys", "online-2", func(string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if len(bodies) != 3 {
		t.Fatalf("expected 3 requests, got %d", len(bodies))
	}
	if v, ok := bodies[0]["enable_thinking"]; !ok || v != false {
		t.Fatalf("first online Stream must send enable_thinking=false, got %v", bodies[0])
	}
	if _, ok := bodies[1]["enable_thinking"]; ok {
		t.Fatalf("StreamOffline must omit enable_thinking, got %v", bodies[1])
	}
	if v, ok := bodies[2]["enable_thinking"]; !ok || v != false {
		t.Fatalf("subsequent online Stream must still send enable_thinking=false, got %v", bodies[2])
	}
}
