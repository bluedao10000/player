package content

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"folio.local/apps/api/content/internal/testsupport"
)

func TestBroadcastWeek(t *testing.T) {
	now := time.Date(2026, time.December, 13, 18, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		region string
		start  string
		end    string
	}{
		{"global", "2026-12-07T00:00:00Z", "2026-12-14T00:00:00Z"},
		{"cn", "2026-12-14T00:00:00+08:00", "2026-12-21T00:00:00+08:00"},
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
    'regions',jsonb_build_object('cn',$1::timestamptz))),
('sample','roleplay/episode-2',jsonb_build_object('chapter','episode-2','episode',2,
    'regions',jsonb_build_object('cn',$2::timestamptz,'global',$3::timestamptz))),
('sample','chapter/episode-3','{"chapter":{"href":"/work/sample/chapter/episode-3"}}'),
('sample','roleplay/episode-3',jsonb_build_object('work','sample','chapter','episode-3','episode',3,
    'regions',jsonb_build_object('jp',$3::timestamptz - interval '7 days'),'jpPublishedAt',$3::timestamptz,
    'scenes','[{"opening":"hidden"}]'::jsonb)),
('sample','chapter/episode-4','{"chapter":{"href":"/work/sample/chapter/episode-4"}}'),
('sample','roleplay/episode-4',jsonb_build_object('chapter','episode-4','episode',4,
    'regions',jsonb_build_object('jp',$3::timestamptz))),
('sample','chapter/episode-5','{"chapter":{"href":"/work/sample/chapter/episode-5"}}'),
('sample','roleplay/episode-5',jsonb_build_object('chapter','episode-5','episode',5,
    'regions',jsonb_build_object('jp',$3::timestamptz),'jpPublishedAt',$2::timestamptz)),
('sample','chapter/episode-6','{"chapter":{"href":"/work/sample/chapter/episode-6"}}'),
('sample','roleplay/episode-6',jsonb_build_object('chapter','episode-6','episode',6,
    'regions','{}'::jsonb,'jpPublishedAt',$3::timestamptz)),
('sample','roleplay/no-public-chapter',jsonb_build_object('chapter','no-public-chapter','episode',3,
    'regions',jsonb_build_object('cn',$1::timestamptz))),
('withdrawn','world','{"work":{"title":"Withdrawn work"}}'),
('withdrawn','chapter/episode-1','{"chapter":{"href":"/work/withdrawn/chapter/episode-1"}}'),
('withdrawn','roleplay/episode-1',jsonb_build_object('chapter','episode-1','episode',1,
    'regions',jsonb_build_object('cn',$1::timestamptz)))`,
		cnStart.Add(3*time.Hour), cnEnd, cnStart); err != nil {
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
	res := read(http.MethodGet, "?region=cn", http.StatusOK)
	var response struct{ Items []map[string]any }
	if err := json.Unmarshal(res.Body.Bytes(), &response); err != nil || len(response.Items) != 2 {
		t.Fatalf("incorrect response: %s (%v)", res.Body, err)
	}
	for i, tc := range []struct {
		chapter string
		episode float64
		status  string
		at      time.Time
	}{
		{"episode-3", 3, "aired", cnStart},
		{"episode-1", 1, "scheduled", cnStart.Add(3 * time.Hour)},
	} {
		item := response.Items[i]
		raw, _ := item["airedAt"].(string)
		at, err := time.Parse(time.RFC3339, raw)
		if len(item) != 7 || item["work"] != "sample" || item["workName"] != "Sample work" ||
			item["href"] != "/work/sample/chapter/"+tc.chapter || item["chapter"] != tc.chapter ||
			item["status"] != tc.status || item["episode"] != tc.episode || err != nil || !at.Equal(tc.at) {
			t.Fatalf("%s: incorrect or unsafe fields %v", tc.chapter, item)
		}
	}
	head := read(http.MethodHead, "?region=cn", http.StatusOK)
	if head.Body.Len() != 0 {
		t.Fatal("HEAD sent a response body")
	}
	read(http.MethodGet, "", http.StatusBadRequest)
	global := read(http.MethodGet, "?region=global", http.StatusOK)
	if err := json.Unmarshal(global.Body.Bytes(), &response); err != nil || len(response.Items) != 2 {
		t.Fatalf("unexpected global result %s: %v", global.Body, err)
	}
	for i, chapter := range []string{"episode-2", "episode-3"} {
		item := response.Items[i]
		at, err := time.Parse(time.RFC3339, item["airedAt"].(string))
		if err != nil || !at.Equal(cnStart) || item["chapter"] != chapter || item["status"] != "aired" || len(item) != 7 {
			t.Fatalf("incorrect global item %v", item)
		}
	}
	read(http.MethodGet, "?region=unknown", http.StatusBadRequest)
	read(http.MethodPost, "?region=cn", http.StatusMethodNotAllowed)
}
