package aiprovider

import "testing"

func TestRemotePreviewUsesMagpieOnly(t *testing.T) {
	t.Setenv("CONTENT_AI_MODE", "magpie-only")
	t.Setenv("MAGPIE_BASE_URL", "https://gateway.example/v1/")
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/fixture")
	t.Setenv("MAGPIE_API_KEY", "test-mp")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_BASE_URL", "https://api.openai.com/v1")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_MODEL", "unused")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_API_KEY", "unused")
	t.Setenv("EXPLORATION_MODEL_BASE_URL", "https://api.openai.com/v1")
	for _, config := range []func() (Client, error){CompanionConfig, func() (Client, error) { return StreamConfig("EDITOR_ROLEPLAY_MODEL") }} {
		c, err := config()
		if err != nil || c.Base != "https://gateway.example/v1" || c.key != "test-mp" || c.Model != "codex/fixture" || !c.stream.gateway || c.stream.protocol != "chat_completions" {
			t.Fatalf("preview routing: %v", err)
		}
	}
	t.Setenv("MAGPIE_API_KEY", "")
	if _, err := StreamConfig("EDITOR_ROLEPLAY_MODEL"); err == nil {
		t.Fatal("unexpected fallback to preview credentials")
	}
}
