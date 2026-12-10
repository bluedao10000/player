package main

import (
	"strings"
	"testing"
)

func TestCompanionStepRejectsEndpointOverrideBeforeOpeningDB(t *testing.T) {
	t.Setenv("DATABASE_URL", "")
	t.Setenv("FOLIO_AGENT_PRODUCER_URL", "https://producer.invalid")
	t.Setenv("FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER", "fixture-producer-xxxxxxxxxxxxxxxxxxxxxxxx")
	t.Setenv("FOLIO_AGENT_PRODUCER_TOKEN_USAGE", "fixture-usage-yyyyyyyyyyyyyyyyyyyyyyyyyyyy")
	for _, override := range []string{"https://other.invalid", "https://producer.invalid/path", "https://producer.invalid?", ""} {
		err := companionMediaStep(t.Context(), []string{"-slot", "1", "-agent", override})
		if err == nil || !strings.Contains(err.Error(), "step agent") {
			t.Fatalf("override should fail before DB access: %v", err)
		}
	}
}
