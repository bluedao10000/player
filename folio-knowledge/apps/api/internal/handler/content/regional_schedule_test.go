package content

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"anime-agent/api/internal/testsupport"
	"github.com/jackc/pgx/v5"
)

func TestGlobalScheduleMatchesRoleplay(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	_, err := db.Exec(ctx, `
 INSERT INTO knowledge_content_publications(work,revision,digest,published,sitemap) VALUES ('series','1','x',true,'{"items":[]}');
 INSERT INTO knowledge_content_pages(work,page,body) VALUES ('series','world','{"work":{"title":"Series"}}');
 INSERT INTO knowledge_content_pages(work,page,body)
 SELECT 'series','chapter/'||n,jsonb_build_object('chapter',jsonb_build_object('href','/work/series/chapter/'||n)) FROM generate_series(1,6) n;
 INSERT INTO knowledge_content_pages(work,page,body)
 SELECT 'series','roleplay/'||n, jsonb_build_object('work','series','chapter',n::text,'episode',n,'revision',1,'scenes','[{}]'::jsonb) || extra
 FROM (VALUES
 (1,'{"regions":{"jp":"2026-12-10T00:00:00Z"},"jpPublishedAt":"2026-12-15T15:00:00Z"}'::jsonb),
 (2,'{"regions":{"jp":"2026-12-12T00:00:00Z","global":"2026-12-18T12:00:00Z"},"jpPublishedAt":"2026-12-15T16:00:00Z"}'),
 (3,'{"regions":{"jp":"2026-12-15T00:00:00Z"}}'),
 (4,'{"regions":{"cn":"2026-12-15T00:00:00Z"}}'),
 (5,'{"regions":{"jp":"2026-12-19T00:00:00Z"},"jpPublishedAt":"2026-12-15T16:00:00Z"}'),
 (6,'{"regions":{"jp":"2026-12-14T00:00:00Z"},"jpPublishedAt":"2026-12-15T16:00:00Z","scenes":[]}')) AS fixture(n,extra)`)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)
	start, end, _ := broadcastWeek(now, "global")
	var raw []byte
	if err = db.QueryRow(ctx, weeklyUpdatesQuery, "global", start, end, now).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var weekly struct {
		Items []struct {
			Chapter, Status string
			AiredAt         time.Time
		}
	}
	if err = json.Unmarshal(raw, &weekly); err != nil || len(weekly.Items) != 3 {
		t.Fatalf("weekly: %s %v", raw, err)
	}
	for idx, want := range []string{"2026-12-15T15:00:00Z", "2026-12-18T12:00:00Z", "2026-12-19T00:00:00Z"} {
		item := weekly.Items[idx]
		if item.AiredAt.UTC().Format(time.RFC3339) != want || (item.Status == "aired") != (idx == 0) {
			t.Fatalf("incorrect release: %+v", item)
		}
		var result struct{ Regions map[string]time.Time }
		if err = db.QueryRow(ctx, regionalRoleplayQuery, "series", item.Chapter, "global", false).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		if err = json.Unmarshal(raw, &result); err != nil || !result.Regions["global"].Equal(item.AiredAt) {
			t.Fatalf("inconsistent: %s", raw)
		}
	}
	for _, chapter := range []string{"3", "4", "6"} {
		if err = db.QueryRow(ctx, regionalRoleplayQuery, "series", chapter, "global", false).Scan(&raw); err != pgx.ErrNoRows {
			t.Fatalf("exposed %s: %v", chapter, err)
		}
	}
	if _, err = db.Exec(ctx, "UPDATE knowledge_content_publications SET published=false, sitemap=NULL WHERE work='series'"); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow(ctx, regionalRoleplayQuery, "series", "1", "global", true).Scan(&raw); err != pgx.ErrNoRows {
		t.Fatalf("withdrawn: %v", err)
	}
}
