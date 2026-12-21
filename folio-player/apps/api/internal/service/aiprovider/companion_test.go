package aiprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCompanionConfigInheritance(t *testing.T) {
	keys := strings.Fields("EXPLORATION_MODEL_BASE_URL EXPLORATION_MODEL_MODEL EXPLORATION_MODEL_API EXPLORATION_MODEL_PROTOCOL EXPLORATION_MODEL_ACCOUNT EXPLORATION_MODEL_API_KEY EXPLORATION_MODEL_ALLOW_PRIVATE_HTTP EXPLORATION_MODEL_REASONING_EFFORT EXPLORATION_MODEL_TEMPERATURE CONTENT_AI_MODE CONTENT_AI_BASE_URL CONTENT_AI_PROVIDER CONTENT_AI_MODEL CONTENT_AI_PROTOCOL CONTENT_AI_API_KEY CONTENT_AI_ACCOUNT MAGPIE_BASE_URL MAGPIE_CONTENT_MODEL MAGPIE_ACCOUNT MAGPIE_API_KEY DEEPSEEK_API_KEY QIANWEN_API_KEY QIANWEN_TOKEN_PLAN_API_KEY RESEARCH_OPENAI_API_KEY OPENAI_API_KEY RESEARCH_MODEL")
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
