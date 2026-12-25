package gateway

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRemoteMagpie(t *testing.T) {
	t.Setenv("CONTENT_AI_MODE", "magpie-only")
	t.Setenv("MAGPIE_BASE_URL", "https://gateway.example/v1/")
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/fixture")
	t.Setenv("MAGPIE_API_KEY", "test-gateway-secret")
	t.Setenv("MAGPIE_ACCOUNT", "example")
	r, err := Magpie()
	if err != nil || r.Base != "https://gateway.example/v1" || r.Model != "codex/fixture" || r.Key != "test-gateway-secret" || r.Account != "example" {
		t.Fatalf("remote configuration: %v", err)
	}
	data, err := json.Marshal(r)
	if err != nil || strings.Contains(string(data), r.Key) {
		t.Fatal("route must omit credentials from JSON")
	}
	for _, raw := range []string{"", "http://gateway.example/v1", "https://gateway.example:65536/v1", "https://localhost/v1", "https://127.0.0.2/v1", "https://[::1]/v1", "https://host.docker.internal", "https://API.OpenAI.com./v1", "https://chatgpt.com", "https://someone@gateway.example/v1", "https://gateway.example/v1?token=bad", "https://gateway.example/v1#bad"} {
		t.Run(raw, func(t *testing.T) {
			t.Setenv("MAGPIE_BASE_URL", raw)
			if _, err := Magpie(); err == nil || !strings.Contains(err.Error(), "MAGPIE_BASE_URL") {
				t.Fatal("accepted invalid gateway")
			}
		})
	}
	for _, model := range []string{"", "model", "route/", "/model", "route/a b"} {
		t.Setenv("MAGPIE_CONTENT_MODEL", model)
		if _, err := Magpie(); err == nil || !strings.Contains(err.Error(), "MAGPIE_CONTENT_MODEL") {
			t.Fatal("accepted invalid route")
		}
	}
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/fixture")
	t.Setenv("MAGPIE_API_KEY", "")
	t.Setenv("OPENAI_API_KEY", "unused")
	if _, err := Magpie(); err == nil || !strings.Contains(err.Error(), "MAGPIE_API_KEY") {
		t.Fatal("missing gateway credential must fail")
	}
}
