package reader

import (
	"bytes"
	"context"
	"encoding/json"
	sqltest "folio.local/apps/api/internal/testsupport/fixtures"
	"net/http/httptest"
	"testing"
	"time"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/testsupport"
	"folio.local/apps/api/internal/testsupport/knowledge"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestExplorationMultipleSessions(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	type identity struct{ id, token string }
	newReader := func(address string) (who identity) {
		t.Helper()
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, q.FindOrCreateReader, address).Scan(&who.id); err != nil {
				return err
			}
			var err error
			who.token, err = newSession(ctx, tx, who.id)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return who
	}
	owner := newReader("multi-session-owner@example.invalid")
	other := newReader("multi-session-guest@example.invalid")

	started := make(chan ExplorationJob, 4)
	release := make(chan struct{})
	runtime := NewExplorationRuntime(db, 2, exploreTestExecutor(func(ctx context.Context, t *TurnExecution) (TurnResult, error) {
		started <- t.Job
		select {
		case <-release:
		case <-ctx.Done():
			return TurnResult{}, ctx.Err()
		}
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, t.Publish("测试回答", nil, nil)
	}))
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { defer close(done); runtime.Run(runCtx) }()
	defer func() { cancel(); <-done }()
	router := gin.New()
	Routes(router, db, runtime)
	const path = "/api/v1/reader/exploration/tidepost"

	type snapshot struct {
		Code      string
		SessionID string
		Chapter   string
		Scene     string
		Turns     []exploreTurn
		Sessions  []exploreSessionSummary
	}
	request := func(who identity, method, suffix string, body any, want int) (out snapshot) {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, path+suffix, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+who.token)
		req.Header.Set("X-Reader-ID", who.id)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s %s: got %d want %d, body=%s", method, suffix, res.Code, want, res.Body.String())
		}
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	if _, err := db.Exec(ctx, q.SavePosition, owner.id, "/work/tidepost/chapter/night-courier", "海风里的夜班邮差", "白帆港", 25, "passage-unstamped-letter", "", time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	initial := request(owner, "GET", "", nil, 200)
	if !uuid4.MatchString(initial.SessionID) || initial.Chapter != "night-courier" || initial.Scene != "" {
		t.Fatalf("initial session=%+v", initial)
	}
	second := eventID()
	body := exploreInput{ID: second, Scene: "ferry-register"}
	created := request(owner, "POST", "/sessions", body, 200)
	if created.SessionID != second || created.Chapter != "last-ferry" || created.Scene != body.Scene {
		t.Fatalf("new session=%+v", created)
	}
	list := request(owner, "GET", "/sessions", nil, 200)
	logout := httptest.NewRequest("POST", "/api/v1/reader/logout", nil)
	logout.Header.Set("Authorization", "Bearer "+owner.token)
	logout.Header.Set("X-Reader-ID", owner.id)
	res := httptest.NewRecorder()
	router.ServeHTTP(res, logout)
	if res.Code != 204 {
		t.Fatalf("logout: %d", res.Code)
	}
	owner = newReader("multi-session-owner@example.invalid")
	if resumed := request(owner, "GET", "", nil, 200); resumed.SessionID != second {
		t.Fatalf("different session after sign-in: %+v", resumed)
	}
	if list.SessionID != second || len(list.Sessions) != 2 || list.Sessions[1].ID != initial.SessionID {
		t.Fatalf("session list=%+v", list)
	}
	firstURL, secondURL := "?session="+initial.SessionID, "?session="+second
	for _, link := range []string{firstURL, "?session=" + eventID()} {
		if missing := request(other, "GET", link, nil, 404); missing.Code != "session_unavailable" || missing.SessionID != "" {
			t.Fatalf("unavailable session response=%+v", missing)
		}
	}
	if own := request(other, "GET", "", nil, 200); own.SessionID == initial.SessionID || len(own.Turns) != 0 {
		t.Fatalf("unexpected fallback session=%+v", own)
	}
	if invalid := request(owner, "POST", "/position"+firstURL, exploreInput{Chapter: "missing-chapter"}, 404); invalid.Code != "scope_unavailable" {
		t.Fatal("invalid chapter reported as an unavailable session")
	}
	request(other, "POST", "/position"+secondURL, exploreInput{Chapter: "night-courier"}, 404)

	one := exploreInput{ID: eventID(), Question: "第一段会话的问题", Scene: "unstamped-letter"}
	two := exploreInput{ID: one.ID, Question: "第二段会话的问题"}
	for _, data := range []struct {
		url, session, question string
		in                     exploreInput
	}{
		{firstURL, initial.SessionID, one.Question, one},
		{secondURL, second, two.Question, two},
	} {
		s := request(owner, "POST", data.url, data.in, 200)
		if s.SessionID != data.session || len(s.Turns) != 1 || s.Turns[0].Question != data.question || s.Turns[0].Status != "running" {
			t.Fatalf("isolated submission=%+v", s)
		}
	}
	awaitJob := func() ExplorationJob {
		t.Helper()
		select {
		case job := <-started:
			return job
		case <-time.After(3 * time.Second):
			t.Fatal("job did not dispatch")
			return ExplorationJob{}
		}
	}
	a, b := awaitJob(), awaitJob()
	if a.Run == b.Run || a.Work != "tidepost" || b.Work != a.Work || a.SessionID == b.SessionID {
		t.Fatalf("unexpected dispatches: %+v %+v", a, b)
	}
	close(release)

	deadline := time.Now().Add(3 * time.Second)
	for _, url := range []string{firstURL, secondURL} {
		for {
			s := request(owner, "GET", url, nil, 200)
			if s.Turns[0].Status == "completed" {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("turn did not complete: %+v", s)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	titles := request(owner, "GET", "/sessions", nil, 200)
	if len(titles.Sessions) != 2 || titles.Sessions[0].Title != two.Question || titles.Sessions[1].Title != one.Question {
		t.Fatalf("session titles=%+v", titles.Sessions)
	}

	// Move the first session independently, then inspect the other session.
	request(owner, "POST", "/position"+firstURL, exploreInput{Chapter: "lighthouse"}, 200)
	otherState := request(owner, "GET", secondURL, nil, 200)
	if otherState.Chapter != "last-ferry" || otherState.Turns[0].Question != two.Question {
		t.Fatalf("second session position or history changed: %+v", otherState)
	}

	sameScope := exploreInput{ID: eventID(), Question: "相同位置的新问题", Scene: one.Scene}
	request(owner, "POST", secondURL, sameScope, 200)
	if job := awaitJob(); job.Scene != one.Scene {
		t.Fatalf("same chapter and scene leaked conversation history: %+v", job)
	}
	for {
		s := request(owner, "GET", secondURL, nil, 200)
		if s.Turns[1].Status == "completed" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("same-scope turn did not complete: %+v", s)
		}
		time.Sleep(10 * time.Millisecond)
	}

	progressAt := time.Now().UnixMilli()
	if _, err := db.Exec(ctx, q.SavePosition, owner.id, "/work/tidepost/chapter/night-courier", "海风里的夜班邮差", "白帆港", 0, "", "", progressAt-1); err != nil {
		t.Fatal(err)
	}
	var zeroAnchor string
	if err := db.QueryRow(ctx, q.Exploration["ReadAnchor"], owner.id, "tidepost", "night-courier", int64(1)).Scan(&zeroAnchor); err == nil && zeroAnchor != "" {
		t.Fatalf("0%% empty anchor should not resolve to %q", zeroAnchor)
	}
	if _, err := db.Exec(ctx, q.SavePosition, owner.id, "/work/tidepost/chapter/night-courier", "海风里的夜班邮差", "白帆港", 50, "reading-inscription", "", progressAt); err != nil {
		t.Fatal(err)
	}
	partial := exploreInput{ID: eventID(), Question: "目前读到的线索", Chapter: "night-courier"}
	request(owner, "POST", secondURL, partial, 200)
	partialJob := awaitJob()
	if _, err := db.Exec(ctx, q.SavePosition, owner.id, "/work/tidepost/chapter/night-courier", "海风里的夜班邮差", "白帆港", 95, "reading-departure", "", progressAt+1); err != nil {
		t.Fatal(err)
	}
	var anchor string
	if err := db.QueryRow(ctx, sqltest.ExploreTurnReadAnchor, partialJob.Run).Scan(&anchor); err != nil || anchor != "reading-inscription" {
		t.Fatalf("paragraph anchor=%q err=%v", anchor, err)
	}
	for {
		s := request(owner, "GET", secondURL, nil, 200)
		if s.Turns[2].Status == "completed" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("partial turn did not complete: %+v", s)
		}
		time.Sleep(10 * time.Millisecond)
	}

	if _, err := db.Exec(ctx, sqltest.WithdrawExploreWorld); err != nil {
		t.Fatal(err)
	}
	fresh := newReader("fresh-after-withdrawal@example.invalid")
	if missing := request(fresh, "GET", "", nil, 404); missing.Code != "work_unavailable" {
		t.Fatalf("missing work confused with an expired session: %+v", missing)
	}
	replay := request(owner, "POST", firstURL, one, 200)
	if len(replay.Turns) != 1 || replay.Chapter != "lighthouse" {
		t.Fatalf("replay changed location or turn count: %+v", replay)
	}
	reselect := request(owner, "POST", "/sessions", body, 200)
	if reselect.SessionID != second || len(reselect.Turns) != 3 || reselect.Scene != "" {
		t.Fatalf("session create replay changed existing session: %+v", reselect)
	}
	request(owner, "POST", firstURL, exploreInput{ID: eventID(), Question: "这个章节已撤回", Chapter: "night-courier"}, 404)
}
