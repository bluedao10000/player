package content

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"anime-agent/api/internal/testsupport"
)

func TestBroadcastWeek(t *testing.T) {
	now := time.Date(2026, time.December, 13, 18, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		region string
		start  string
		end    string
	}{
		{"cn", "2026-12-14T00:00:00+08:00", "2026-12-21T00:00:00+08:00"},
		{"global", "2026-12-07T00:00:00Z", "2026-12-14T00:00:00Z"},
	} {
		start, end, ok := broadcastWeek(now, tc.region)
		if !ok || start.Format(time.RFC3339) != tc.start || end.Format(time.RFC3339) != tc.end {
			t.Fatalf("%s: got %v to %v", tc.region, start, end)
		}
	}
}

func TestPublicWeeklyUpdates(t *testing.T) {
	db := testsupport.Database(t)
	now := time.Date(2026, time.December, 13, 18, 0, 0, 0, time.UTC)
	cnStart, cnEnd, _ := broadcastWeek(now, "cn")
	globalStart, globalEnd, _ := broadcastWeek(now, "global")
	ctx := context.Background()
	if _, err := db.Exec(ctx, `INSERT INTO knowledge_content_publications(work,revision,digest,published,sitemap) VALUES
('sample','1','x',true,'{"items":[]}'),('withdrawn','1','x',false,NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, `INSERT INTO knowledge_content_pages(work,page,body) VALUES
('sample','world','{"work":{"title":"Sample work","intro":"hidden"}}'),
('sample','chapter/episode-1','{"chapter":{"title":"hidden","href":"/work/sample/chapter/episode-1"}}'),
('sample','chapter/episode-2','{"chapter":{"title":"hidden","href":"/work/sample/chapter/episode-2"}}'),
('sample','roleplay/episode-1',jsonb_build_object('chapter','episode-1','episode',1,'editorial','hidden',
    'regions',jsonb_build_object('cn',$1::timestamptz,'global',$2::timestamptz))),
('sample','roleplay/episode-2',jsonb_build_object('chapter','episode-2','episode',2,
    'regions',jsonb_build_object('cn',$3::timestamptz,'global',$4::timestamptz))),
('sample','roleplay/no-public-chapter',jsonb_build_object('chapter','no-public-chapter','episode',3,
    'regions',jsonb_build_object('cn',$1::timestamptz))),
('withdrawn','world','{"work":{"title":"Withdrawn work"}}'),
('withdrawn','chapter/episode-1','{"chapter":{"href":"/work/withdrawn/chapter/episode-1"}}'),
('withdrawn','roleplay/episode-1',jsonb_build_object('chapter','episode-1','episode',1,
    'regions',jsonb_build_object('cn',$1::timestamptz)))`,
		cnStart.Add(3*time.Hour), globalEnd, cnEnd, globalStart); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+prefix+"weekly-updates", weeklyUpdates(db, func() time.Time { return now }))
	read := func(method, query string, status int) *httptest.ResponseRecorder {
		t.Helper()
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(method, prefix+"weekly-updates"+query, nil))
		if res.Code != status {
			t.Fatalf("%s %s status %d want %d: %s", method, query, res.Code, status, res.Body)
		}
		return res
	}
	for _, tc := range []struct {
		region  string
		chapter string
		episode float64
		status  string
	}{
		{"cn", "episode-1", 1, "scheduled"}, {"global", "episode-2", 2, "aired"},
	} {
		res := read(http.MethodGet, "?region="+tc.region, http.StatusOK)
		var response struct{ Items []map[string]any }
		if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil || len(response.Items) != 1 {
			t.Fatalf("%s: incorrect response: %s (%v)", tc.region, res.Body, err)
		}
		item := response.Items[0]
		if len(item) != 7 || item["work"] != "sample" || item["workName"] != "Sample work" ||
			item["href"] != "/work/sample/chapter/"+tc.chapter || item["chapter"] != tc.chapter ||
			item["status"] != tc.status || item["episode"] != tc.episode || item["airedAt"] == nil {
			t.Fatalf("%s: incorrect or unsafe fields %v", tc.region, item)
		}
	}
	head := read(http.MethodHead, "?region=cn", http.StatusOK)
	if head.Body.Len() != 0 {
		t.Fatal("HEAD sent a response body")
	}
	read(http.MethodGet, "", http.StatusBadRequest)
	read(http.MethodGet, "?region=unknown", http.StatusBadRequest)
	read(http.MethodPost, "?region=cn", http.StatusMethodNotAllowed)
}
