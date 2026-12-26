package reader

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	q "folio.local/apps/api/internal/repository/queries/reader"
	domain "folio.local/apps/api/internal/service/exploration"
	fixture "folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestReaderActivityScopesAndContent(t *testing.T) {
	ensureReaderAppRole(t)
	t.Setenv("ROLEPLAY_ENABLED", "true")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "pilot/episode-1,pilot/episode-2,pilot/episode-3,pilot/episode-4")
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "test-roleplay-activity-token")
	var batchCalls atomic.Int32
	var batchStatus atomic.Int32
	content := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-roleplay-activity-token" || r.Header.Get("X-Reader-ID") != "" || r.Header.Get("X-Guest-Token") != "" {
			t.Error("activity request did not isolate reader credentials from content")
		}
		if r.URL.Path == "/api/v1/knowledge/roleplay/activity-metadata" {
			batchCalls.Add(1)
			if status := batchStatus.Load(); status != 0 {
				w.WriteHeader(int(status))
				return
			}
			var input struct {
				Region   string            `json:"region"`
				Episodes []activityEpisode `json:"episodes"`
			}
			decoder := json.NewDecoder(r.Body)
			decoder.DisallowUnknownFields()
			if err := decoder.Decode(&input); err != nil || r.Method != "POST" || input.Region != "cn" {
				t.Errorf("invalid anonymous metadata request: %+v, %v", input, err)
			}
			items := []any{}
			for _, key := range input.Episodes {
				switch key {
				case activityEpisode{"pilot", "episode-1"}:
					items = append(items, json.RawMessage(`{"work":"pilot","chapter":"episode-1","episode":1,"revision":7,
 "scenes":[{"id":"parlor","characterName":"归人"}],
 "followups":[{"chapter":"episode-2","episode":2,"predictionIndex":1},
 {"chapter":"episode-3","episode":3,"predictionIndex":1},{"chapter":"episode-5","episode":5,"predictionIndex":1}]}`))
				case activityEpisode{"pilot", "episode-2"}:
					items = append(items, json.RawMessage(`{"work":"pilot","chapter":"episode-2","episode":2,"revision":5,"scenes":[],"followups":[]}`))
				case activityEpisode{"pilot", "episode-4"}:
				default:
					t.Errorf("unexpected metadata request %+v", key)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
			return
		}
		if r.URL.Path == "/api/v1/knowledge/worlds/pilot/episodes/episode-3/roleplay" {
			_, _ = w.Write([]byte(`{"work":"pilot","chapter":"episode-3","episode":3,"revision":8,
 "regions":{"cn":"2020-01-01T00:00:00Z"},"scenes":[{"id":"parlor","characterName":"归人"}],
 "editorial":{"followups":[{"chapter":"episode-1","revision":7,"predictionIndex":1,"outcome":"open","prediction":{"title":"hidden followup"}}]}}`))
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(content.Close)
	t.Setenv("ROLEPLAY_CONTENT_API_URL", content.URL)
	api := newExplorationTestAPI(t, true)
	api.exec(t, fixture.GrantLegacyReaderLanguagePermissions)
	restricted := api.db.Config()
	restricted.ConnConfig.RuntimeParams["role"] = "reader_app"
	readerDB, err := pgxpool.NewWithConfig(api.ctx, restricted)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(readerDB.Close)
	api.router = gin.New()
	Routes(api.router, readerDB)

	var guestID string
	guestToken := strings.Repeat("a", 64)
	if err := api.db.QueryRow(api.ctx, q.CreateGuest, tokenDigest(guestToken), tokenDigest("test ip")).Scan(&guestID); err != nil {
		t.Fatal(err)
	}
	var otherID, otherToken string
	if err := pgx.BeginFunc(api.ctx, api.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(api.ctx, q.FindOrCreateReader, "activity-other@example.invalid").Scan(&otherID); err != nil {
			return err
		}
		var err error
		otherToken, err = newSession(api.ctx, tx, otherID)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	seedRole := func(reader, chapter, scene, state string, revision int64) string {
		t.Helper()
		id := eventID()
		api.exec(t, q.ConfirmEpisodeWatched, reader, "pilot", chapter)
		api.exec(t, q.CreateRoleplaySession, reader, "pilot", chapter, id, scene, revision)
		api.exec(t, q.SaveRoleplayTurn, reader, "pilot", chapter, id, state)
		return id
	}
	const spoke = `{"mode":"acting","turns":[{"action":"speak","text":"secret reader text","answer":"secret answer"}]}`
	wantedRole := seedRole(api.reader, "episode-1", "parlor", spoke, 7)
	seedRole(api.reader, "episode-1", "parlor", strings.Replace(spoke, `"acting"`, `"ended"`, 1), 7)
	seedRole(api.reader, "episode-1", "parlor", `{"mode":"analysis","turns":[{"action":"predict"}]}`, 7)
	seedRole(api.reader, "episode-1", "parlor", spoke, 6)
	seedRole(api.reader, "episode-1", "removed", spoke, 7)
	seedRole(api.reader, "episode-4", "withdrawn", spoke, 1)
	guestRole := seedRole(guestID, "episode-1", "parlor", spoke, 7)
	for _, guess := range []struct {
		chapter    string
		revision   int64
		prediction int
	}{{"episode-1", 7, 1}, {"episode-1", 6, 0}, {"episode-2", 5, 2}, {"episode-4", 1, 0}} {
		api.exec(t, q.ConfirmEpisodeWatched, api.reader, "pilot", guess.chapter)
		api.exec(t, q.SaveEpisodeGuess, api.reader, "pilot", guess.chapter, guess.revision, guess.prediction, "secret guess note")
	}
	const exploreChapter = "last-ferry"
	wantedExplore := seedActivityExploration(t, api, api.reader, exploreChapter, "chapter", true)
	seedActivityExploration(t, api, api.reader, "", "work", false)
	seedActivityExploration(t, api, otherID, "", "work", true)

	read := func(path, token, guest, id string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/reader/"+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		req.Header.Set("X-Guest-Token", guest)
		req.Header.Set("X-Reader-ID", id)
		out := httptest.NewRecorder()
		api.router.ServeHTTP(out, req)
		if out.Code != status || out.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("%s status %d, want %d: %s", path, out.Code, status, out.Body)
		}
		return out
	}
	read("activity", "", "", "", 401)
	read("activity", strings.Repeat("b", 64), guestToken, guestID, 401)
	read("activity", api.token, guestToken, otherID, 409)
	read("activity?cursor=bad", api.token, "", api.reader, 400)
	page := activityTestResponse(t, read("activity", api.token, guestToken, api.reader, 200))
	if batchCalls.Load() != 1 || len(page.Conversations) != 2 || len(page.Guesses) != 2 || page.NextCursor != "" {
		t.Fatalf("unexpected page: %+v / %d batches", page, batchCalls.Load())
	}
	if item := page.Conversations[0]; item.Kind != "exploration" || item.SessionID != wantedExplore || item.Chapter != exploreChapter || item.UpdatedAt < 1 {
		t.Fatalf("unexpected exploration: %+v", item)
	}
	if item := page.Conversations[1]; item.Kind != "roleplay" || item.SessionID != wantedRole || item.CharacterName != "归人" || item.Revision != 7 || item.Scene != "parlor" {
		t.Fatalf("unexpected roleplay: %+v", item)
	}
	if guess := page.Guesses[0]; guess.Chapter != "episode-2" || guess.RevealChapter != "" || guess.Watched != nil {
		t.Fatalf("unexpected waiting guess: %+v", guess)
	}
	if guess := page.Guesses[1]; guess.PredictionIndex != 1 || guess.RevealChapter != "episode-3" || guess.RevealEpisode != 3 || guess.Watched == nil || *guess.Watched {
		t.Fatalf("unexpected available guess: %+v", guess)
	}
	api.exec(t, q.ConfirmEpisodeWatched, api.reader, "pilot", "episode-3")
	watched := activityTestResponse(t, read("activity", api.token, "", api.reader, 200))
	if guess := watched.Guesses[1]; guess.Watched == nil || !*guess.Watched {
		t.Fatalf("watch not recognized: %+v", guess)
	}
	guest := activityTestResponse(t, read("activity", "", guestToken, guestID, 200))
	if len(guest.Conversations) != 1 || guest.Conversations[0].SessionID != guestRole || len(guest.Guesses) != 0 {
		t.Fatalf("unexpected guest activity: %+v", guest)
	}
	other := activityTestResponse(t, read("activity", otherToken, "", otherID, 200))
	if len(other.Conversations) != 1 || other.Conversations[0].Work != "tidepost" || other.Conversations[0].Episode != 0 || len(other.Guesses) != 0 {
		t.Fatalf("unexpected other account activity: %+v", other)
	}
	for range activityScanSize + 1 {
		seedActivityExploration(t, api, api.reader, "", "work", true)
	}
	roles := activityTestResponse(t, read("activity?kind=roleplay", api.token, "", api.reader, 200))
	if len(roles.Conversations) != 1 || roles.Conversations[0].SessionID != wantedRole || len(roles.Guesses) != 0 {
		t.Fatalf("recent questions displaced the roleplay conversation: %+v", roles)
	}
	beforePreview := batchCalls.Load()
	preview := activityTestResponse(t, read("activity", api.token, "", api.reader, 200))
	if len(preview.Conversations) != activityPageSize || len(preview.Guesses) != 2 || preview.NextCursor == "" || batchCalls.Load() != beforePreview+1 {
		t.Fatalf("first page lost guesses or sent more than one batch: %+v", preview)
	}
	remaining := activityTestResponse(t, read("activity?cursor="+url.QueryEscape(preview.NextCursor), api.token, "", api.reader, 200))
	if len(remaining.Guesses) != 2 || remaining.NextCursor != "" {
		t.Fatalf("preview displaced the timeline: %+v", remaining)
	}

	batchStatus.Store(http.StatusNotFound)
	read("activity", api.token, "", api.reader, http.StatusServiceUnavailable)
	const revealPath = "roleplay/pilot/episode-3"
	history := read(revealPath+"?history=1", api.token, "", api.reader, 200)
	if strings.Contains(history.Body.String(), "hidden followup") {
		t.Fatal("history revealed a followup")
	}
	var locked bool
	if err := api.db.QueryRow(api.ctx, q.EpisodeGuessLocked, api.reader, "pilot", "episode-1").Scan(&locked); err != nil || locked {
		t.Fatalf("activity or episode history locked the guess: %t %v", locked, err)
	}
	read(revealPath, api.token, "", api.reader, 200)
	if err := api.db.QueryRow(api.ctx, q.EpisodeGuessLocked, api.reader, "pilot", "episode-1").Scan(&locked); err != nil || !locked {
		t.Fatalf("ordinary episode did not lock the exposed guess: %t %v", locked, err)
	}
	resumable := seedRole(api.reader, "episode-3", "parlor", spoke, 8)
	stale := seedRole(api.reader, "episode-3", "parlor", spoke, 7)
	room := read(revealPath+"/sessions/"+resumable+"?history=1", api.token, "", api.reader, 200)
	var historyRoom roleplaySession
	if json.Unmarshal(room.Body.Bytes(), &historyRoom) != nil || historyRoom.ID != resumable || historyRoom.Entry == nil {
		t.Fatalf("historical room did not restore exactly: %s", room.Body)
	}
	read(revealPath+"/sessions/"+stale+"?history=1", api.token, "", api.reader, 409)
	read(revealPath+"/sessions/"+resumable+"?history=1", otherToken, "", otherID, 403)
}

func TestReaderActivityCursorAndPageBound(t *testing.T) {
	api := newExplorationTestAPI(t, true)
	for range activityPageSize + 5 {
		seedActivityExploration(t, api, api.reader, "", "work", true)
	}
	api.exec(t, fixture.SetActivityExploreTurnTime, api.reader, time.Date(2026, 1, 1, 0, 0, 0, 123456000, time.UTC))
	first := activityTestResponse(t, api.readerRequest("GET", "activity", nil))
	if len(first.Conversations) != activityPageSize || first.NextCursor == "" {
		t.Fatalf("unexpected first page: %+v", first)
	}
	second := activityTestResponse(t, api.readerRequest("GET", "activity?cursor="+url.QueryEscape(first.NextCursor), nil))
	if len(second.Conversations) != 5 || second.NextCursor != "" {
		t.Fatalf("unexpected second page: %+v", second)
	}
	seen := map[string]bool{}
	last := ""
	for _, item := range slices.Concat(first.Conversations, second.Conversations) {
		if seen[item.SessionID] || (last != "" && item.SessionID >= last) || item.UpdatedAt != 1767225600123 {
			t.Fatalf("invalid activity order or duplicate: %+v", item)
		}
		seen[item.SessionID] = true
		last = item.SessionID
	}
}

func seedActivityExploration(t *testing.T, api explorationTestAPI, who, chapter, kind string, spoke bool) string {
	t.Helper()
	version, _, err := domain.ResolveVersion(api.ctx, api.db, "tidepost", chapter, "")
	if err != nil {
		t.Fatal(err)
	}
	session := eventID()
	api.exec(t, q.Exploration["CreateSession"], who, "tidepost", session, chapter, "", kind)
	if spoke {
		api.exec(t, fixture.InsertLegacyExploreTurn, who, session, eventID(), version, "secret exploration question", chapter, "", "secret exploration answer", "")
	}
	return session
}

func activityTestResponse(t *testing.T, result *httptest.ResponseRecorder) (page activityResponse) {
	t.Helper()
	if result.Code != 200 || strings.Contains(result.Body.String(), "secret") {
		t.Fatalf("invalid activity response: %d %s", result.Code, result.Body)
	}
	if err := json.Unmarshal(result.Body.Bytes(), &page); err != nil || page.Conversations == nil || page.Guesses == nil {
		t.Fatalf("invalid activity payload: %s %v", result.Body, err)
	}
	return page
}

func TestReaderActivityCursorValidatesInput(t *testing.T) {
	for _, input := range [][]string{{""}, {"a!"}, {"a", "b"}, {strings.Repeat("a", 561)}} {
		if _, _, err := decodeActivityCursor(input); err == nil {
			t.Errorf("accepted invalid input %q", input)
		}
	}
	if at, key, err := decodeActivityCursor(nil); at != nil || key != "" || err != nil {
		t.Fatalf("failed first page: %v %q %v", at, key, err)
	}
	page, err := (service{}).activityPage(context.Background(), nil, "unused")
	if err != nil || page.Conversations == nil || page.Guesses == nil || page.NextCursor != "" {
		t.Fatalf("unexpected empty page: %+v %v", page, err)
	}
}

func TestReaderActivityFirstPageReservesConversations(t *testing.T) {
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "test-activity-preview-credential")
	t.Setenv("ROLEPLAY_ENABLED", "true")
	t.Setenv("ROLEPLAY_PILOT_EPISODES", "")
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Episodes []activityEpisode
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		items := make([]activityMetadata, 0, len(request.Episodes))
		for _, key := range request.Episodes {
			items = append(items, activityMetadata{activityEpisode: key, Episode: 1, Revision: 1})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	}))
	t.Cleanup(remote.Close)
	t.Setenv("ROLEPLAY_CONTENT_API_URL", remote.URL)
	now := time.Now()
	var rows []activityRow
	for i := range activityPageSize + 1 {
		chapter := fmt.Sprintf("episode-%d", i+1)
		rows = append(rows, activityRow{Kind: "guess", Work: "work", Chapter: chapter, Revision: 1,
			UpdatedAt: now.Add(-time.Duration(i) * time.Second), Key: "guess/work/" + chapter + "/1", Timeline: true})
	}
	for i := range 3 {
		id := eventID()
		rows = append(rows, activityRow{Kind: "exploration", Work: "work", SessionID: id,
			UpdatedAt: now.Add(-time.Duration(60+i) * time.Second), Key: "exploration/work//" + id})
	}
	page, err := (service{}).activityPage(context.Background(), rows, "unused")
	if err != nil || len(page.Conversations) != 2 || len(page.Guesses) != activityPageSize || page.NextCursor == "" {
		t.Fatalf("first page lost conversations: %+v %v", page, err)
	}
}
