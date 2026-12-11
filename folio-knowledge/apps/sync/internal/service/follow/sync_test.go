package follow

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"anime-agent/api/internal/testsupport"
)

func TestFollowChanges(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	if _, err := db.Exec(ctx, `WITH work AS (INSERT INTO works(canonical_title) VALUES ('Fixture') RETURNING id)
		INSERT INTO work_sources SELECT id, 'bangumi', '123', 'https://bgm.tv/subject/123' FROM work`); err != nil {
		t.Fatal(err)
	}
	var phase atomic.Int32
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, japan)
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/calendar":
			io.WriteString(w, `[{"weekday":{"id":4},"items":[{"id":123,"type":2,"name":"Fixture","air_date":"2026-10-01","collection":{"doing":44}}]}]`)
		case "/v0/episodes":
			if phase.Load() == 3 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			airdate, summary := "2026-12-10", ""
			if phase.Load() >= 2 {
				airdate, summary = "2026-12-17", "A newer description."
			}
			fmt.Fprintf(w, `{"total":1,"data":[{"id":999,"subject_id":123,"type":0,"ep":4,"sort":4,"airdate":%q,"name":"Episode 4","desc":%q}]}`, airdate, summary)
		case "/regions":
			w.Header().Set("ETag", `"v1"`)
			if r.Header.Get("If-None-Match") == `"v1"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			io.WriteString(w, `{"siteMeta":{"site1":{"type":"onair","urlTemplate":"https://platform1.test/{{id}}","regions":["CN","TW"]},"site2":{"type":"onair","urlTemplate":"https://platform2.test/{{id}}","regions":["CN"]}},
				"items":[{"title":"Fixture","type":"tv","lang":"ja","begin":"2026-10-01T01:00:00Z",
				"sites":[{"site":"bangumi","id":"123"},{"site":"site1","id":"abc","begin":"2026-10-01T03:00:00Z"},{"site":"site2","id":"def","begin":"2026-10-08T03:00:00Z"}]}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer origin.Close()
	c := collector{api: origin.URL, regionURL: origin.URL + "/regions", http: origin.Client(), now: now}

	for step, expected := range []int{8, 8, 10, 10} {
		phase.Store(int32(step))
		if err := c.cycle(ctx, store{db}, "", nil); err != nil {
			t.Fatal(err)
		}
		var count, matched int
		if err := db.QueryRow(ctx, `SELECT count(*), count(work_id) FROM anime_follow_changes`).Scan(&count, &matched); err != nil {
			t.Fatal(err)
		}
		if count != expected || matched != expected {
			t.Fatalf("phase %d: got %d changes and %d linked, expected %d", step, count, matched, expected)
		}
	}

	var oldDate, newDate, currentDate, season, issue string
	var year, seasonEpisode, regionalCN int
	var lastSuccess, lastAttempt time.Time
	err := db.QueryRow(ctx, `
SELECT edit.previous->>'air_date', edit.payload->>'air_date', latest.payload->>'air_date', edit.season, edit.season_year, edit.episode,
       st.last_success_at, st.last_attempt_at, st.error,
       (SELECT count(*) FROM anime_follow_records WHERE source='bangumi-data' AND region='CN')
FROM anime_follow_changes edit
JOIN anime_follow_records latest USING (source, scope, record_key)
JOIN anime_follow_source_status st USING (source, scope)
WHERE edit.kind='schedule' AND edit.scope='episodes:123' AND edit.previous IS NOT NULL`).
		Scan(&oldDate, &newDate, &currentDate, &season, &year, &seasonEpisode, &lastSuccess, &lastAttempt, &issue, &regionalCN)
	if err != nil {
		t.Fatal(err)
	}
	if oldDate != "2026-12-10" || newDate != "2026-12-17" || currentDate != newDate || season != "FALL" || year != 2026 ||
		seasonEpisode != 4 || !lastAttempt.After(lastSuccess) || issue != "/v0/episodes returned HTTP 503" || regionalCN != 2 {
		t.Fatalf("schedule=%q → %q (current %q) season=%s %d episode=%d success=%s attempt=%s error=%q CN=%d",
			oldDate, newDate, currentDate, season, year, seasonEpisode, lastSuccess, lastAttempt, issue, regionalCN)
	}
}

func TestOutOfOrderSuccessfulFetchSurvivesNewerFailure(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	s := store{db}
	started := make(chan struct{})
	failed := make(chan struct{})
	result := make(chan error)
	go func() {
		result <- s.collect(ctx, bangumi, "calendar", func(_ context.Context, _ string) (snapshot, error) {
			close(started)
			<-failed
			return snapshot{Records: []record{{Work: "1", Key: "1:work", Kind: "work", Region: "und", URL: "https://bgm.tv/subject/1", Payload: map[string]string{"title": "old success"}}}}, nil
		})
	}()
	select {
	case <-started:
	case err := <-result:
		t.Fatalf("initial fetch failed: %v", err)
	}
	expected := errors.New("unavailable")
	err := s.collect(ctx, bangumi, "calendar", func(_ context.Context, _ string) (snapshot, error) {
		return snapshot{}, expected
	})
	close(failed)
	if !errors.Is(err, expected) {
		t.Fatal(err)
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	var issue, title string
	err = db.QueryRow(ctx, `SELECT error, payload->>'title' FROM anime_follow_source_status
		JOIN anime_follow_records USING (source,scope) WHERE source='bangumi' AND scope='calendar'`).Scan(&issue, &title)
	if err != nil || issue != expected.Error() || title != "old success" {
		t.Fatalf("latest failure = %q, retained title = %q, query = %v", issue, title, err)
	}
}

func TestAirDatePrecision(t *testing.T) {
	for _, tc := range []struct{ source, date, precision string }{
		{"2017-1-8", "2017-01-08", "date"},
		{"2026-12", "", "month"},
		{"2099", "", "year"},
		{"0000-00-00", "", "unknown"},
	} {
		date, precision := airDate(tc.source)
		if date != tc.date || precision != tc.precision {
			t.Errorf("%s yielded %q (%s), want %q (%s)", tc.source, date, precision, tc.date, tc.precision)
		}
	}
}

func TestRecentEpisodes(t *testing.T) {
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, japan)
	var episodes []episodeItem
	for i := 20; i >= 1; i-- {
		episodes = append(episodes, episodeItem{ID: i, Sort: float64(i), Airdate: fmt.Sprintf("2026-12-%02d", i)})
	}
	latest := recentEpisodes(episodes, now, map[int]bool{19: true})
	if len(latest) != 13 || latest[0].ID != 5 || latest[11].ID != 16 || latest[12].ID != 19 {
		t.Errorf("recent episodes = %v", latest)
	}
}
