package content_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"folio.local/apps/api/content/internal/handler/content"
	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/testsupport"
)

func TestSharedPublishedContent(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if err := (knowledge.Catalog{Files: testsupport.WorldFiles}).Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(content.Handler(db, ""))
	t.Cleanup(srv.Close)
	work := "/api/v1/knowledge/worlds/tidepost"
	read := func(path string, status int) string {
		t.Helper()
		res, err := srv.Client().Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != status {
			t.Fatalf("%s: status %d want %d: %s (%v)", path, res.StatusCode, status, body, err)
		}
		return string(body)
	}
	release := func(withdraw bool, want int64) {
		t.Helper()
		revision, err := knowledge.ReleaseContent(ctx, db, "tidepost", withdraw)
		if err != nil || revision != want {
			t.Fatalf("release (withdraw=%t): revision=%d want %d: %v", withdraw, revision, want, err)
		}
	}
	read(work, 404)
	release(false, 1)
	release(false, 1)
	for _, tc := range []struct {
		method, path, text string
		status             int
	}{
		{"GET", "/api/v1/knowledge/discovery", `"slug": "tidepost"`, 200},
		{"GET", "/api/v1/knowledge/worlds/tidepost/chapters/last-ferry", "船票少了一张", 200},
		{"GET", "/api/v1/knowledge/worlds/tidepost/characters/mio", `"slug": "mio"`, 200},
		{"GET", "/api/v1/knowledge/worlds/tidepost/scenes/ferry-register", "passage-ferry-register", 200},
		{"GET", "/api/v1/knowledge/sitemap-entries", "/work/tidepost/chapter/last-ferry", 200},
		{"HEAD", "/api/v1/knowledge/worlds/tidepost", "", 200},
		{"GET", "/api/v1/knowledge/worlds/unknown", "", 404},
		{"GET", "/api/v1/knowledge/worlds?placement=other", "", 400},
		{"POST", "/api/v1/knowledge/worlds/tidepost", "", 405},
		{"GET", "/api/v1/reader/paypal/orders", "", 404},
		{"POST", "/api/v1/admin/knowledge/works", "", 404},
	} {
		req, err := http.NewRequest(tc.method, srv.URL+tc.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != tc.status || !strings.Contains(string(body), tc.text) ||
			(tc.method == http.MethodHead && len(body) != 0) {
			t.Fatalf("%s %s: status=%d expected=%d content=%q error=%v", tc.method, tc.path, res.StatusCode, tc.status, body, err)
		}
	}

	chapter := work + "/chapters/last-ferry"
	scene := work + "/scenes/ferry-register"
	sitemap := "/api/v1/knowledge/sitemap-entries"
	original := read(chapter, 200)
	const updated = "船票少了一张。隔离快照标记。"
	result, err := db.Exec(ctx, `UPDATE chapter_blocks SET text=$1
WHERE chapter='last-ferry' AND text LIKE '%船票少了一张%'`, updated)
	if err != nil || result.RowsAffected() == 0 {
		t.Fatalf("edit chapter source: %v (%v)", result, err)
	}
	if read(chapter, 200) != original {
		t.Fatal("unreleased edit changed the active snapshot")
	}
	if _, err := db.Exec(ctx, `ALTER TABLE knowledge_content_pages ADD CONSTRAINT fixture_reject_update
CHECK (body::text NOT LIKE '%隔离快照标记%')`); err != nil {
		t.Fatal(err)
	}
	if _, err := knowledge.ReleaseContent(ctx, db, "tidepost", false); err == nil {
		t.Fatal("expected the injected insert failure")
	}
	if read(chapter, 200) != original {
		t.Fatal("failed publication changed the active snapshot")
	}
	if _, err := db.Exec(ctx, `ALTER TABLE knowledge_content_pages DROP CONSTRAINT fixture_reject_update`); err != nil {
		t.Fatal(err)
	}
	release(false, 2)
	if !strings.Contains(read(chapter, 200), updated) {
		t.Fatal("chapter snapshot did not refresh")
	}
	if !strings.Contains(read(scene, 200), "/work/tidepost/chapter/last-ferry#passage-ferry-register") {
		t.Fatal("scene lost its legacy chapter link")
	}
	// Load the bundled graph without running the fixture's optional upstream enrichment.
	if _, err := db.Exec(ctx, `UPDATE knowledge_sources SET type='world-original' WHERE name='bebop-tv-guide'`); err != nil {
		t.Fatal(err)
	}
	if err := knowledge.Sweep(ctx, db, "bebop-tv-guide", true, false); err != nil {
		t.Fatal(err)
	}
	other := "/api/v1/knowledge/worlds/cowboy-bebop-tv"
	read(other, 404)
	if revision, err := knowledge.ReleaseContent(ctx, db, "cowboy-bebop-tv", false); err != nil || revision != 1 {
		t.Fatalf("publish second work: revision=%d: %v", revision, err)
	}
	otherBody := read(other, 200)

	release(true, 3)
	release(true, 3)
	if read(other, 200) != otherBody {
		t.Fatal("withdrawing one work changed the other work")
	}
	for _, path := range []string{work, chapter, scene, work + "/characters/mio"} {
		read(path, 404)
	}
	for _, path := range []string{sitemap, "/api/v1/knowledge/worlds", "/api/v1/knowledge/discovery"} {
		body := read(path, 200)
		if !strings.Contains(body, "cowboy-bebop-tv") || strings.Contains(body, "tidepost") || strings.Contains(body, "/work/tidepost/chapter/last-ferry") {
			t.Fatalf("incorrect published works after withdrawal in %s: %s", path, body)
		}
	}
	release(false, 4)
	if !strings.Contains(read(chapter, 200), updated) || !strings.Contains(read(sitemap, 200), "/work/tidepost/chapter/last-ferry") {
		t.Fatal("republication did not restore legacy links to the updated content")
	}
}
