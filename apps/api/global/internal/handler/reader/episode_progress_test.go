package reader

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"folio.local/apps/agent/compat/global/roleplay"
)

func TestEpisodeProgressRequiresAuthoritativeContent(t *testing.T) {
	var count atomic.Int32
	content := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.URL.Path != "/api/v1/knowledge/worlds/pilot/episodes/episode-1/roleplay" ||
			r.URL.Query().Get("region") != "global" || r.URL.Query().Get("readerProgress") != "1" ||
			r.Header.Get("Authorization") != "Bearer test-roleplay-token" {
			t.Error("unexpected content request")
		}
		_, _ = w.Write([]byte(`{"work":"pilot","chapter":"episode-1","episode":1,"revision":1,"regions":{"global":"2026-01-01T00:00:00Z"}}`))
	}))
	t.Cleanup(content.Close)
	t.Setenv("CONTENT_API_URL", "http://127.0.0.1:1")
	t.Setenv("ROLEPLAY_CONTENT_API_URL", content.URL)
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "test-roleplay-token")
	t.Setenv("ROLEPLAY_ENABLED", "true")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "pilot/episode-1")
	ctx := context.Background()
	scope := roleplayScope{work: "pilot", chapter: "episode-1", region: "global"}
	if _, err := scope.progress(ctx); !errors.Is(err, errProgressContentUnavailable) {
		t.Fatalf("unexpected error when the upstream omits the closure status: %v", err)
	}
	outside := roleplayScope{work: "pilot", chapter: "episode-2", region: "global"}
	if _, err := outside.publication(ctx); !errors.Is(err, roleplay.ErrPublicationUnavailable) {
		t.Fatalf("unexpected error outside pilot: %v", err)
	}
	t.Setenv("ROLEPLAY_ENABLED", "false")
	if _, err := scope.progress(ctx); !errors.Is(err, roleplay.ErrPublicationUnavailable) {
		t.Fatalf("unexpected error when roleplay is disabled: %v", err)
	}
	if count.Load() != 1 {
		t.Fatal("out-of-scope requests reached the content service")
	}
}
