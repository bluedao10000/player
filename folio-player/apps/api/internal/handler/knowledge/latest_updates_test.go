package knowledge

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestLatestUpdatesUsesDomesticPilotsBeforeLimitingAndRevalidates(t *testing.T) {
	var calls atomic.Int32
	var available atomic.Bool
	available.Store(true)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		query := r.URL.Query()
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/knowledge/latest-updates" ||
			query.Get("region") != "cn" || query.Get("pilotWork") != "pilot" || query.Get("pilotEpisode") != "pilot/episode-two" ||
			r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("If-None-Match") != "" || r.Header.Get("Cache-Control") != "no-cache" {
			t.Errorf("unexpected upstream request %s %s %v", r.Method, r.URL, r.Header)
		}
		w.Header().Set("Set-Cookie", "private=hidden")
		var items []string
		for i := range 13 {
			items = append(items, fmt.Sprintf(`{"work":"other-%[1]d","chapter":"episode-two","workName":"Other","episode":2,"status":"aired","href":"/work/other-%[1]d/chapter/episode-two","availableAt":"2026-12-10T00:00:00Z","airedAt":"2026-12-09T00:00:00Z","revision":1}`, i))
		}
		if available.Load() {
			items = append(items,
				`{"work":"pilot","chapter":"episode-three","workName":"Pilot","episode":3,"status":"aired","href":"/work/pilot/chapter/episode-three","availableAt":"2026-12-10T00:00:00Z","airedAt":"2026-12-09T00:00:00Z","revision":1}`,
				`{"work":"pilot","chapter":"episode-two","workName":"Pilot","episode":2,"status":"aired","href":"/work/pilot/chapter/episode-two","availableAt":"2026-12-10T00:00:00Z","airedAt":"2026-12-09T00:00:00Z","revision":4,"image":"https://private-r2.example/cover?signature=private","source":"private draft"}`)
		}
		_, _ = io.WriteString(w, `{"items":[`+strings.Join(items, ",")+`]}`)
	}))
	t.Cleanup(upstream.Close)
	t.Setenv("WEEKLY_CONTENT_API_URL", upstream.URL)
	t.Setenv("ROLEPLAY_CONTENT_API_URL", upstream.URL)
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "configured-roleplay-token")
	t.Setenv("WEEKLY_ENABLED", "true")
	t.Setenv("ROLEPLAY_ENABLED", "true")
	t.Setenv("WEEKLY_PILOT_WORKS", "pilot")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "pilot/episode-two")
	router := gin.New()
	Routes(router, nil)
	read := func(router *gin.Engine, method, query, tag string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1/knowledge/latest-updates"+query, nil)
		req.Header.Set("Cookie", "private=hidden")
		req.Header.Set("Authorization", "Bearer private")
		req.Header.Set("If-None-Match", tag)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != status || res.Header().Get("Set-Cookie") != "" {
			t.Fatalf("%s %s: got %d, want %d: %s", method, query, res.Code, status, res.Body)
		}
		return res
	}
	const cn = "?region=cn&pilotWork=other&pilotEpisode=other/episode-two"
	first := read(router, http.MethodGet, cn, "", http.StatusOK)
	var feed latestFeed
	if err := json.Unmarshal(first.Body.Bytes(), &feed); err != nil || len(feed.Items) != 1 || feed.Items[0].Revision != 4 ||
		feed.Items[0].Episode != 2 || strings.Contains(first.Body.String(), "private") {
		t.Fatalf("unexpected feed: %s (%v)", first.Body, err)
	}
	tag := first.Header().Get("ETag")
	if tag == "" || !strings.Contains(first.Header().Get("Cache-Control"), "no-cache") ||
		read(router, http.MethodGet, cn, tag, http.StatusNotModified).Body.Len() != 0 ||
		read(router, http.MethodHead, cn, "", http.StatusOK).Header().Get("ETag") != tag {
		t.Fatal("incorrect validators")
	}
	available.Store(false)
	after := read(router, http.MethodGet, cn, tag, http.StatusOK)
	if after.Body.String() != `{"items":[]}` || after.Header().Get("ETag") == tag {
		t.Fatalf("withdrawn feed did not change: %s", after.Body)
	}
	read(router, http.MethodGet, "?region=global", "", http.StatusBadRequest)
	for _, flag := range []string{"ROLEPLAY_ENABLED", "WEEKLY_ENABLED"} {
		t.Setenv(flag, "false")
		off := gin.New()
		Routes(off, nil)
		read(off, http.MethodGet, cn, "", http.StatusServiceUnavailable)
		t.Setenv(flag, "true")
	}
	if calls.Load() != 4 {
		t.Fatalf("wanted a live request for each valid request: %d", calls.Load())
	}
}

func TestExplicitCatalogLatest(t *testing.T) {
	t.Setenv("ROLEPLAY_CATALOG_RELEASES", "w/first/a@2026-01-01T00:00:00Z w/second/b@2026-01-02T00:00:00Z w/next/c@2027-01-01T00:00:00Z blocked/a/b@2026-01-01T00:00:00Z")
	now := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	works := map[string]bool{"w": true}
	load := func(_ context.Context, w, id string) ([]byte, error) {
		if w != "w" || id == "c" {
			t.Fatal("unreleased entry read")
		}
		return []byte(`{"work":{"title":"试聊"}}`), nil
	}
	verify := func(w, ch, id string, raw []byte, at time.Time) (int, int64, error) { return 9, 123, nil }
	feed, err := catalogUpdates(t.Context(), now, works, nil, verify, load)
	items := visibleLatestUpdates(feed, works, nil).Items
	if err != nil || len(items) != 1 || items[0].Chapter != "second" || items[0].Revision != 123 {
		t.Fatalf("%+v %v", items, err)
	}
	t.Setenv("ROLEPLAY_CONTENT_API_URL", "invalid")
	r := gin.New()
	RoutesWithCatalog(r, nil, verify)
	out := httptest.NewRecorder()
	r.ServeHTTP(out, httptest.NewRequest("GET", "/api/v1/knowledge/latest-updates?region=cn", nil))
	if out.Code != 503 {
		t.Fatalf("remote failure must not enable catalog: %d", out.Code)
	}
}
