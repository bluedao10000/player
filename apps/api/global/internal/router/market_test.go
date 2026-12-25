package router

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"folio.local/apps/api/global/internal/config"
	domestic "folio.local/apps/api/internal/router"
	"go.uber.org/zap"
)

func TestClientCannotSelectMarket(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.RawQuery != "region=global" || r.Header.Get("X-Reader-Site-Context") != "" {
			t.Errorf("wrong market forwarded %q", r.URL)
		}
		switch r.URL.Path {
		case "/api/v1/knowledge/weekly-updates":
			fmt.Fprint(w, `{"items":[]}`)
		case "/api/v1/knowledge/worlds/sample/episodes/episode-1/roleplay":
			if r.Header.Get("Authorization") != "Bearer fixture" {
				t.Error("missing service credential")
			}
			fmt.Fprint(w, `{"work":"sample","chapter":"episode-1","revision":1,"episode":1,"regions":{"global":"2999-01-01T00:00:00Z","cn":"2000-01-01T00:00:00Z"},"scenes":[{"opening":"private-dialogue"}]}`)
		default:
			t.Errorf("unexpected upstream path %s", r.URL)
		}
	}))
	defer server.Close()
	t.Setenv("FOLIO_MARKET", "global")
	t.Setenv("FOLIO_AGENT_READER_LANE", "reader-cn")
	if _, err := config.LoadAPIAgents(); err == nil {
		t.Fatal("domestic lane accepted by global reader")
	}
	t.Setenv("FOLIO_AGENT_READER_LANE", "")
	t.Setenv("CONTENT_API_URL", server.URL)
	t.Setenv("WEEKLY_CONTENT_API_URL", "")
	t.Setenv("ROLEPLAY_CONTENT_API_URL", "")
	t.Setenv("WEEKLY_PILOT_WORKS", "")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "")
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "fixture")
	t.Setenv("WEEKLY_ENABLED", "true")
	t.Setenv("ROLEPLAY_ENABLED", "true")
	check := func(api http.Handler, path string, want int, body string) {
		t.Helper()
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("X-Reader-Site-Context", "global-v1")
		req.Header.Set("Authorization", "Bearer private-reader")
		out := httptest.NewRecorder()
		api.ServeHTTP(out, req)
		if out.Code != want || !strings.Contains(out.Body.String(), body) || strings.Contains(out.Body.String(), "private-dialogue") {
			t.Fatalf("%s: %d %s", path, out.Code, out.Body)
		}
	}
	global := New(nil, zap.NewNop())
	check(global, "/api/v1/reader/methods", 404, "")
	check(global, "/api/v1/knowledge/weekly-updates?region=cn", 400, "")
	check(global, "/api/v1/knowledge/weekly-updates?region=global&region=cn", 400, "")
	check(global, "/api/v1/knowledge/weekly-updates?region=global", 200, "items")
	check(global, "/api/v1/global-reader/roleplay/sample/episode-1/status?region=cn", 200, "scheduled")
	t.Setenv("FOLIO_MARKET", "cn")
	cn := domestic.New(nil, zap.NewNop())
	check(cn, "/api/v1/global-reader/methods", 404, "")
	check(cn, "/api/v1/knowledge/weekly-updates?region=global", 400, "")
	if calls.Load() != 2 {
		t.Fatalf("unexpected upstream calls %d", calls.Load())
	}
}
