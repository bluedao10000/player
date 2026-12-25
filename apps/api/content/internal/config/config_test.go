package config

import (
	"strings"
	"testing"
)

func TestCompanionBinding(t *testing.T) {
	const url = "https://producer.invalid"
	t.Setenv("FOLIO_AGENT_PRODUCER_URL", url)
	key := strings.Repeat("p", 32)
	t.Setenv("FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER", key)
	for _, usage := range []string{"", "short", key} {
		t.Setenv("FOLIO_AGENT_PRODUCER_TOKEN_USAGE", usage)
		if _, err := LoadCompanionAgent(""); err == nil || strings.Contains(err.Error(), key) {
			t.Fatalf("invalid credentials: %v", err)
		}
	}
	t.Setenv("FOLIO_AGENT_PRODUCER_TOKEN_USAGE", strings.Repeat("u", 32))
	for _, override := range []string{"", url, url + "/"} {
		target, err := LoadCompanionAgent(override)
		if err != nil || !target.MatchesEndpoint(url) || strings.Contains(target.Redact(key), key) {
			t.Fatalf("producer binding: %v", err)
		}
	}
	if _, err := LoadCompanionAgent("https://other.invalid"); err == nil {
		t.Fatal("accepted endpoint override")
	}
}
