package content_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"folio.local/apps/api/content"
	"folio.local/apps/api/content/internal/testsupport"
	sqltest "folio.local/apps/api/content/internal/testsupport/fixtures"
	"folio.local/apps/api/internal/router"
	"github.com/jackc/pgx/v5"
	"go.uber.org/zap"
)

func TestContentReaderRequiresOptIn(t *testing.T) {
	t.Setenv("FOLIO_CONTENT_HTTP_ROUTES", "")
	ctx := context.Background()
	if reader, err := content.OpenReader(ctx, "", "invalid secret", ""); reader != nil || err != nil {
		t.Fatal("an existing content DSN alone must not enable embedded reads")
	}
	for _, cfg := range [][2]string{{"typo", ""}, {"embedded", ""}, {"embedded", "invalid secret"}} {
		if reader, err := content.OpenReader(ctx, cfg[0], cfg[1], ""); reader != nil || err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("invalid configuration must fail without exposing the DSN: %v", err)
		}
	}
}

func TestEmbeddedPublishedContent(t *testing.T) {
	t.Setenv("FOLIO_CONTENT_HTTP_ROUTES", "")
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, sqltest.SeedEmbeddedContent); err != nil {
		t.Fatal(err)
	}
	const token = "fixture-content-token"
	reader, err := content.OpenReader(ctx, "embedded", os.Getenv("DATABASE_URL"), token)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reader.Close)
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	t.Cleanup(upstream.Close)
	for _, name := range []string{"CONTENT_API_URL", "WEEKLY_CONTENT_API_URL", "ROLEPLAY_CONTENT_API_URL", "OPS_CHAPTER_CONTENT_URL"} {
		t.Setenv(name, upstream.URL)
	}
	t.Setenv("WEEKLY_ENABLED", "true")
	t.Setenv("ROLEPLAY_ENABLED", "true")
	t.Setenv("WEEKLY_PILOT_WORKS", "sample")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "sample/episode-1")
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", token)
	// No reader pool is needed to serve public projections or character availability.
	api := router.NewWithContent(nil, zap.NewNop(), reader)
	const (
		world  = "/api/v1/knowledge/worlds/sample"
		latest = "/api/v1/knowledge/latest-updates?region=cn"
		weekly = "/api/v1/knowledge/weekly-updates?region=cn"
		status = "/api/v1/reader/roleplay/sample/episode-1/status"
	)
	get := func(path string, code int, want string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		api.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		body := w.Body.String()
		if w.Code != code || !strings.Contains(body, want) || strings.Contains(body, "private-dialogue") || strings.Contains(body, "/work/other/") {
			t.Fatalf("%s: HTTP %d: %s", path, w.Code, body)
		}
		return w
	}
	get(world, 200, "sample")
	get(world+"/chapters/episode-1", 200, "/work/sample/chapter/episode-1")
	get(world+"/episodes/episode-1/roleplay", 404, "")
	get(latest, 200, "sample")
	if w := get(weekly, 200, "sample"); w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("filtered weekly results must not be cached")
	}
	get(status+"?character=mio", 200, `"characterAvailable":true`)
	get(status+"?character=unknown", 200, `"characterAvailable":false`)
	get("/api/v1/reader/roleplay/other/episode-1/status", 404, "")
	if _, err := reader.Roleplay(ctx, "wrong", "sample", "episode-1", false); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("unexpected credential result: %v", err)
	}
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "")
	get(status, 404, "")
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", token)
	// Leave stale projected pages present to prove that the publication flag
	// remains authoritative even if a cleanup job hasn't removed them yet.
	if _, err := db.Exec(ctx, sqltest.WithdrawEmbeddedContent); err != nil {
		t.Fatal(err)
	}
	get(world, 404, "")
	get(status, 404, "")
	for _, path := range []string{weekly, latest} {
		if w := get(path, 200, "[]"); strings.Contains(w.Body.String(), "sample") {
			t.Fatalf("withdrawn content in %s", path)
		}
	}
	reader.Close()
	get(world, 503, "")
	get(weekly, 503, "")
	get(latest, 503, "")
	get(status, 503, "")
	if calls.Load() != 0 {
		t.Fatal("embedded content fell back to an HTTP origin")
	}
}

func TestContentHTTPRouteSelection(t *testing.T) {
	ctx := context.Background()
	t.Setenv("CONTENT_API_URL", "")
	t.Setenv("WEEKLY_CONTENT_API_URL", "")
	t.Setenv("ROLEPLAY_CONTENT_API_URL", "")
	t.Setenv("FOLIO_CONTENT_HTTP_ROUTES", "weekly")
	if _, err := content.OpenReader(ctx, "", "", ""); err == nil {
		t.Fatal("HTTP route overrides require explicit embedded mode")
	}
	db := testsupport.Database(t)
	if _, err := db.Exec(ctx, sqltest.SeedEmbeddedContent); err != nil {
		t.Fatal(err)
	}
	dsn := os.Getenv("DATABASE_URL")
	const token = "fixture-content-token"
	open := func(routes string) (*content.Reader, error) {
		t.Setenv("FOLIO_CONTENT_HTTP_ROUTES", routes)
		reader, err := content.OpenReader(ctx, "embedded", dsn, token)
		if reader != nil {
			t.Cleanup(reader.Close)
		}
		return reader, err
	}
	for _, route := range []string{"weekly", "worlds", "roleplay", "latest"} {
		if _, err := open(route); err == nil {
			t.Fatalf("accepted %q without a valid origin", route)
		}
	}
	t.Setenv("WEEKLY_ENABLED", "true")
	t.Setenv("ROLEPLAY_ENABLED", "true")
	t.Setenv("WEEKLY_PILOT_WORKS", "")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "")
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", token)
	// Every HTTP read returns 404. Any fallback to the embedded data or
	// use of a different route is visible as a status mismatch.
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		private := strings.HasSuffix(r.URL.Path, "/roleplay")
		if (r.Header.Get("Authorization") == "Bearer "+token) != private {
			t.Errorf("unexpected credentials for %s", r.URL)
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(remote.Close)
	t.Setenv("CONTENT_API_URL", remote.URL)
	for _, routes := range []string{"unknown", "weekly,weekly", "worlds,", "weekly,,latest"} {
		if _, err := open(routes); err == nil {
			t.Fatalf("invalid routes accepted: %q", routes)
		}
	}
	for _, route := range []string{"weekly", "latest", "worlds", "roleplay", "worlds,roleplay"} {
		reader, err := open(route)
		if err != nil {
			t.Fatal(err)
		}
		api := router.NewWithContent(nil, zap.NewNop(), reader)
		for name, path := range map[string]string{
			"weekly":   "/api/v1/knowledge/weekly-updates?region=cn",
			"latest":   "/api/v1/knowledge/latest-updates?region=cn",
			"worlds":   "/api/v1/knowledge/worlds/sample",
			"roleplay": "/api/v1/reader/roleplay/sample/episode-1/status",
		} {
			want := http.StatusOK
			if strings.Contains(route, name) {
				want = http.StatusNotFound
				if name == "latest" {
					want = http.StatusServiceUnavailable
				}
			}
			w := httptest.NewRecorder()
			api.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			if w.Code != want {
				t.Fatalf("HTTP routes %s, %s: got %d want %d", route, path, w.Code, want)
			}
		}
	}
}
