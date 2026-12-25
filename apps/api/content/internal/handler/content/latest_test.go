package content

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"folio.local/apps/api/content/internal/testsupport"
)

func TestPublicLatestUpdates(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	now := time.Date(2026, time.December, 14, 0, 0, 0, 0, time.UTC)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	work := func(slug, cover string, published bool) {
		exec(`INSERT INTO knowledge_content_publications(work,revision,digest,published,sitemap)
VALUES ($1,99,'fixture',$2,CASE WHEN $2 THEN '{"items":[]}'::jsonb END)`, slug, published)
		exec(`INSERT INTO knowledge_content_pages(work,page,body) VALUES ($1,'world',
jsonb_build_object('work',jsonb_build_object('title',$1::text,'hero_asset_key',$2::text)))`, slug, cover)
	}
	episode := func(work string, number, revision int, region string, aired, released time.Time, chapter, scenes bool) {
		id := fmt.Sprintf("episode-%d", number)
		href := "/work/" + work + "/chapter/" + id
		exec(`INSERT INTO knowledge_episode_revisions(work,chapter,revision,draft_revision,href,publication,released_at)
VALUES ($1,$2,$3,$3,$4,jsonb_build_object('work',$1::text,'chapter',$2::text,'revision',$3::bigint,'episode',$5::integer,
  'regions',jsonb_build_object($6::text,$7::timestamptz),'source','private evidence','scenes',
  CASE WHEN $9 THEN '[{"id":"scene","opening":"private draft"}]'::jsonb ELSE '[]'::jsonb END),$8)`,
			work, id, revision, href, number, region, aired, released, scenes)
		if chapter {
			exec(`INSERT INTO knowledge_content_pages(work,page,body)
VALUES ($1,'chapter/'||$2,jsonb_build_object('chapter',jsonb_build_object('href',$3::text))) ON CONFLICT DO NOTHING`, work, id, href)
		}
		exec(`INSERT INTO knowledge_content_pages(work,page,body)
SELECT work,'roleplay/'||chapter,publication FROM knowledge_episode_revisions WHERE work=$1 AND chapter=$2 AND revision=$3
ON CONFLICT (work,page) DO UPDATE SET body=excluded.body`, work, id, revision)
	}
	old := now.AddDate(0, 0, -10)
	work("tide", "/art/tide.webp", true)
	episode("tide", 12, 1, "global", old, old, true, true)
	episode("tide", 12, 2, "cn", old, now.Add(-3*time.Hour), true, true)
	episode("tide", 12, 3, "cn", old, now.Add(-time.Minute), true, true)
	episode("tide", 11, 1, "cn", old, now.Add(-30*time.Minute), true, true)
	episode("tide", 13, 1, "cn", now.Add(time.Hour), old, true, true)
	episode("tide", 14, 1, "cn", old, old, true, false)
	episode("tide", 15, 1, "cn", old, old, false, true)
	work("lighthouse", "https://private-r2.example/cover?signature=private", true)
	episode("lighthouse", 2, 1, "cn", now.Add(-2*time.Hour), old, true, true)
	work("hidden", "", false)
	episode("hidden", 1, 1, "cn", old, now.Add(-time.Minute), true, true)
	work("global-only", "", true)
	episode("global-only", 1, 1, "global", old, old, true, true)

	mux := http.NewServeMux()
	mux.HandleFunc("GET "+prefix+"latest-updates", latestUpdates(db, func() time.Time { return now }))
	read := func(method, query, tag string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, prefix+"latest-updates"+query, nil)
		req.Header.Set("If-None-Match", tag)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, query, res.Code, status, res.Body)
		}
		return res
	}
	type item struct {
		Work, Chapter, Href, Status, Image string
		Episode, Revision                  int
		AiredAt, AvailableAt               time.Time
	}
	items := func(res *httptest.ResponseRecorder) []item {
		t.Helper()
		var result struct{ Items []item }
		if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil || result.Items == nil {
			t.Fatalf("%s: %v", res.Body, err)
		}
		return result.Items
	}
	const cn = "?region=cn"
	latest := read(http.MethodGet, cn, "", http.StatusOK)
	updates := items(latest)
	if len(updates) != 2 || updates[0].Work != "lighthouse" || updates[0].Image != "" ||
		!updates[0].AvailableAt.Equal(now.Add(-2*time.Hour)) || updates[1].Work != "tide" || updates[1].Episode != 12 ||
		updates[1].Revision != 3 || !updates[1].AiredAt.Equal(old) || !updates[1].AvailableAt.Equal(now.Add(-3*time.Hour)) ||
		updates[1].Status != "aired" || updates[1].Href != "/work/tide/chapter/episode-12" || updates[1].Image != "/art/tide.webp" {
		t.Fatalf("unexpected shelf: %+v", updates)
	}
	if strings.Contains(latest.Body.String(), "private") || strings.Contains(latest.Body.String(), "scenes") {
		t.Fatal(latest.Body.String())
	}
	tag := latest.Header().Get("ETag")
	if tag == "" || read(http.MethodGet, cn, "W/"+tag, http.StatusNotModified).Body.Len() != 0 ||
		read(http.MethodHead, cn, "", http.StatusOK).Body.Len() != 0 {
		t.Fatal("missing validator or unexpected body")
	}
	read(http.MethodGet, "?region=global", "", http.StatusBadRequest)
	read(http.MethodPost, cn, "", http.StatusMethodNotAllowed)

	// Scope must apply before per-work selection and the global limit.
	for i := range 13 {
		slug := fmt.Sprintf("series-%d", i)
		work(slug, "", true)
		episode(slug, 1, 1, "cn", old, now.Add(-time.Minute), true, true)
	}
	if cap := items(read(http.MethodGet, cn, "", http.StatusOK)); len(cap) != 12 || cap[0].Work == "lighthouse" {
		t.Fatalf("unexpected cap: %+v", cap)
	}
	scoped := items(read(http.MethodGet, cn+"&pilotWork=tide&pilotEpisode=tide/episode-11", "", http.StatusOK))
	if len(scoped) != 1 || scoped[0].Episode != 11 {
		t.Fatalf("pilot scope applied too late: %+v", scoped)
	}

	const tide = cn + "&pilotWork=tide"
	before := read(http.MethodGet, tide, "", http.StatusOK).Header().Get("ETag")
	exec(`DELETE FROM knowledge_content_pages WHERE work='tide' AND page='roleplay/episode-12'`)
	after := read(http.MethodGet, tide, before, http.StatusOK)
	if fallback := items(after); len(fallback) != 1 || fallback[0].Episode != 11 || after.Header().Get("ETag") == before {
		t.Fatalf("withdrawal left the old list visible: %+v", fallback)
	}
}
