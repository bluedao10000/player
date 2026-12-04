package reader

import (
	sqltest "anime-agent/api/internal/testsupport/fixtures"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestExplorationGoldenLifecycle(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	// This second published work exists only to distinguish work isolation from a missing route.
	const otherWork = "exploration-isolation-fixture"
	if _, err := db.Exec(ctx, sqltest.CreateExploreIsolationWorld, otherWork); err != nil {
		t.Fatal(err)
	}
	version, _, err := domain.ResolveVersion(ctx, db, "tidepost", "", "")
	if err != nil {
		t.Fatal(err)
	}
	type identity struct{ id, token string }
	makeReader := func(email string) (who identity) {
		t.Helper()
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, q.FindOrCreateReader, email).Scan(&who.id); err != nil {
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
	owner := makeReader("explorer@example.invalid")
	other := makeReader("other-explorer@example.invalid")
	golden := make(map[string]explorationGoldenCase)
	for _, tc := range loadExplorationGolden(t) {
		golden[tc.ID] = tc
	}

	const secret = "test-only-exploration-token-32-characters"
	t.Setenv("FOLIO_EXPLORATION_TOKEN", secret)
	router := gin.New()
	Routes(router, db)
	const prefix = "/api/v1/reader/exploration/"
	request := func(method, path string, data any, who identity) *httptest.ResponseRecorder {
		payload, _ := json.Marshal(data)
		req := httptest.NewRequest(method, path, bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+who.token)
		req.Header.Set("X-Reader-ID", who.id)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	type snapshot struct {
		Chapter, Scene string
		Turns          []exploreTurn
	}
	assertResponse := func(response *httptest.ResponseRecorder, status int) snapshot {
		t.Helper()
		if response.Code != status {
			t.Fatalf("want HTTP %d, got %d: %s", status, response.Code, response.Body)
		}
		var state snapshot
		if status == http.StatusOK && json.Unmarshal(response.Body.Bytes(), &state) != nil {
			t.Fatalf("invalid snapshot: %s", response.Body)
		}
		return state
	}
	type attempt struct {
		job   exploreJob
		count int
	}
	attempts := make(chan attempt, 16)
	interrupted := make(chan string, 1)
	release := make(chan struct{})
	releasePause := make(chan struct{})
	var pauseReleased sync.Once
	unblockPause := func() { pauseReleased.Do(func() { close(releasePause) }) }
	var released sync.Once
	unblock := func() { released.Do(func() { close(release) }) }
	gapCases := []struct {
		question, code, want string
		story                bool
	}{
		{"从阿澪的角度看，她亲眼看到什么？", "character_knowledge", "看到这里，还看不出这个角色当时究竟知道多少。", true},
		{"What did Arei know at this point?", "character_knowledge", "At this point in the story, it isn't clear what this character knew yet.", true},
		{"从阿澪的角度看，她知道什么？", "writing_failed", "刚才这段没整理好，再试一次看看。", true},
		{"这部作品的导演是谁？", "character_knowledge", "这一处剧情里还没细说，暂时没法确认。", false},
	}
	reviewedQuestions := map[string]string{"讲述阿澪的故事。": "full", "把阿澪的故事讲给没看过的人听。": "limited"}
	counts := make(map[string]int)
	var mu sync.Mutex
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(403)
			return
		}
		var job exploreJob
		if json.NewDecoder(r.Body).Decode(&job) != nil {
			w.WriteHeader(400)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/interrupt") {
			interrupted <- job.Run
			w.WriteHeader(200)
			return
		}
		mu.Lock()
		counts[job.Run]++
		count := counts[job.Run]
		mu.Unlock()
		attempts <- attempt{job, count}
		switch {
		case job.Question == golden["duplicate"].Question && count == 1:
			// The client discarded its HTTP reply while the first Pi attachment was live.
			<-release
			w.WriteHeader(202)
			return
		case job.Question == "我要先暂停这一轮":
			<-releasePause
			// A late result must not replace the interrupted business status.
			json.NewEncoder(w).Encode(map[string]any{"answer": "迟到的回答", "cardIds": []string{}})
			return
		case job.Question == "使用伪造的卡片编号":
			json.NewEncoder(w).Encode(map[string]any{"answer": "伪造", "cardIds": []string{"made-up"}})
			return
		}
		if grade, ok := reviewedQuestions[job.Question]; ok {
			query := map[string]string{"turnId": job.Run, "tool": "get_context", "query": ""}
			reply := request("POST", "/internal/exploration/tools", query, identity{token: job.ToolToken})
			var found struct{ Cards []domain.Card }
			if reply.Code != 200 || json.Unmarshal(reply.Body.Bytes(), &found) != nil {
				t.Errorf("fixture lookup: %s", reply.Body)
				w.WriteHeader(500)
				return
			}
			for _, card := range found.Cards {
				if card.Kind != "evidence" {
					continue
				}
				ids := []string{card.ID}
				json.NewEncoder(w).Encode(map[string]any{"answerStatus": grade, "finalReviewed": true, "answer": card.Text, "cardIds": ids, "artifact": exploreArtifact{Kind: "answer", Title: job.Question, Items: []exploreArtifactItem{{Label: "作品事实", Text: card.Text, CardIDs: ids}}}})
				return
			}
			t.Errorf("no fixture evidence for %s", job.Question)
			w.WriteHeader(500)
			return
		}
		for _, tc := range gapCases {
			if job.Question == tc.question {
				if !tc.story && len(job.CastNames) != 0 {
					t.Errorf("ordinary job received cast metadata: %v", job.CastNames)
				}
				if tc.story && !slices.Contains(job.CastNames, "阿澪") {
					t.Errorf("story dispatch missing edition cast: %v", job.CastNames)
				}
				json.NewEncoder(w).Encode(map[string]any{"answer": "伪造的无据结论", "cardIds": []string{}, "gapCode": tc.code, "answerStatus": "gap"})
				return
			}
		}
		for _, tc := range golden {
			if tc.Question != job.Question {
				continue
			}
			tool := request("POST", "/internal/exploration/tools", map[string]string{"turnId": job.Run, "tool": tc.Tool, "query": tc.Query}, identity{token: job.ToolToken})
			var result struct{ Cards []domain.Card }
			if tool.Code != 200 || json.Unmarshal(tool.Body.Bytes(), &result) != nil {
				http.Error(w, "tool query failed", 500)
				return
			}
			cardIDs := []string{}
			for _, card := range result.Cards {
				cardIDs = append(cardIDs, card.ID)
			}
			json.NewEncoder(w).Encode(map[string]any{"answer": "按已发布证据作答", "cardIds": cardIDs})
			return
		}
		w.WriteHeader(500)
	}))
	defer mock.Close()
	defer unblock()
	defer unblockPause()
	t.Setenv("KNOWLEDGE_RESEARCH_URL", mock.URL)
	const path = prefix + "tidepost"
	awaitAttempt := func() attempt {
		t.Helper()
		select {
		case got := <-attempts:
			return got
		case <-time.After(5 * time.Second):
			t.Fatal("Pi attempt was never dispatched")
		}
		return attempt{}
	}
	awaitTurn := func(id, status string) exploreTurn {
		t.Helper()
		deadline := time.Now().Add(8 * time.Second)
		for time.Now().Before(deadline) {
			state := assertResponse(request("GET", path, nil, owner), 200)
			for _, turn := range state.Turns {
				if turn.ID == id && turn.Status == status {
					return turn
				}
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("turn %s never reached %s", id, status)
		return exploreTurn{}
	}
	checkCards := func(tc explorationGoldenCase, turn exploreTurn) {
		t.Helper()
		var cards []domain.Card
		if err := json.Unmarshal(turn.Cards, &cards); err != nil {
			t.Fatal(err)
		}
		tc.assertCards(t, version, cards)
	}

	duplicate := golden["duplicate"]
	input := exploreInput{ID: eventID(), Question: duplicate.Question, Chapter: duplicate.Chapter, Scene: duplicate.Scene}
	// Assume the first HTTP response was lost. All concurrent retries must observe one turn.
	assertResponse(request("POST", path, input, owner), 200)
	first := awaitAttempt()
	retries := make(chan *httptest.ResponseRecorder, 6)
	for i := 0; i < cap(retries); i++ {
		go func() { retries <- request("POST", path, input, owner) }()
	}
	for i := 0; i < cap(retries); i++ {
		got := assertResponse(<-retries, 200)
		if len(got.Turns) != 1 || got.Turns[0].ID != input.ID || got.Turns[0].Status != "running" {
			t.Fatalf("duplicate request produced unexpected state: %+v", got)
		}
	}
	assertResponse(request("POST", path, exploreInput{ID: eventID(), Question: input.Question, Chapter: input.Chapter, Scene: input.Scene}, owner), 409)
	assertResponse(request("POST", path, exploreInput{ID: input.ID, Question: "变更了问题", Chapter: input.Chapter, Scene: input.Scene}, owner), 409)
	for _, scope := range []struct {
		work string
		who  identity
	}{{"tidepost", other}, {otherWork, owner}} {
		state := assertResponse(request("GET", prefix+scope.work, nil, scope.who), 200)
		if len(state.Turns) != 0 || state.Scene != "" || state.Chapter != "night-courier" {
			t.Fatalf("another reader or work saw private exploration state: %+v", state)
		}
	}
	assertResponse(request("POST", prefix+otherWork, input, owner), 404)
	stolen := request("POST", "/internal/exploration/tools", map[string]string{"turnId": first.job.Run, "tool": "get_context"}, other)
	assertResponse(stolen, 403)
	pause := exploreInput{ID: eventID(), Question: "我要先暂停这一轮", Chapter: input.Chapter, Scene: input.Scene}
	unblock()
	// The client is offline. Only the API recovery loop can reattach the accepted turn.
	recoveryCtx, stopRecovery := context.WithCancel(ctx)
	go ResumeExplorations(recoveryCtx, db)
	defer stopRecovery()
	select {
	case <-time.After(10 * time.Second):
		t.Fatal("offline turn was not recovered")
	case recovered := <-attempts:
		if recovered.count != 2 || recovered.job.Run != first.job.Run {
			t.Fatalf("unexpected recovered run %+v", recovered)
		}
	}
	stopRecovery()
	checkCards(duplicate, awaitTurn(input.ID, "completed"))

	assertResponse(request("POST", path, pause, owner), 200)
	active := awaitAttempt()
	if active.job.Question != pause.Question || len(active.job.History) != 1 || active.job.History[0].Question != input.Question {
		t.Fatalf("expected completed history in same scope: %+v", active.job.History)
	}
	assertResponse(request("POST", path+"/interrupt", pause, other), 200)
	assertResponse(request("POST", path+"/interrupt", pause, owner), 200)
	select {
	case run := <-interrupted:
		if run != active.job.Run {
			t.Fatalf("interrupt dispatched to wrong Pi turn: %s", run)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Pi did not receive interrupt")
	}
	unblockPause()
	expired := request("POST", "/internal/exploration/tools", map[string]string{"turnId": active.job.Run, "tool": "get_context"}, identity{token: active.job.ToolToken})
	assertResponse(expired, 404)
	if turn := awaitTurn(pause.ID, "interrupted"); turn.Answer != "" {
		t.Fatalf("interrupted turn leaked a late answer: %+v", turn)
	}
	resume := golden["interrupt-resume"]
	followup := exploreInput{ID: eventID(), Question: resume.Question, Chapter: resume.Chapter, Scene: resume.Scene}
	assertResponse(request("POST", path, followup, owner), 200)
	next := awaitAttempt()
	if next.job.Run == active.job.Run || len(next.job.History) != 1 || next.job.History[0].Question != input.Question {
		t.Fatalf("continuation reused an interrupted run or included interrupted history: %+v", next)
	}
	checkCards(resume, awaitTurn(followup.ID, "completed"))
	assertResponse(request("POST", path+"/position", exploreInput{Chapter: "last-ferry", Scene: "ferry-register"}, owner), 200)
	assertResponse(request("POST", path, input, owner), 200)
	state := assertResponse(request("GET", path, nil, owner), 200)
	if state.Chapter != "last-ferry" || state.Scene != "ferry-register" || len(state.Turns) != 3 {
		t.Fatalf("replayed turn changed reading position or duplicated history: %+v", state)
	}

	fake := exploreInput{ID: eventID(), Question: "使用伪造的卡片编号", Chapter: input.Chapter}
	assertResponse(request("POST", path, fake, owner), 200)
	if turn := awaitTurn(fake.ID, "failed"); turn.Answer != "" || string(turn.Cards) != "[]" {
		t.Fatalf("invalid citation leaked into state: %+v", turn)
	}
	insufficient := golden["insufficient"]
	noEvidence := exploreInput{ID: eventID(), Question: insufficient.Question, Chapter: insufficient.Chapter}
	assertResponse(request("POST", path, noEvidence, owner), 200)
	refusal := awaitTurn(noEvidence.ID, "completed")
	checkCards(insufficient, refusal)
	if refusal.AnswerStatus != nil || refusal.Answer != "这一处剧情里还没细说，暂时没法确认。" {
		t.Fatalf("unsupported text must be replaced by the insufficiency response: %+v", refusal)
	}
	for _, tc := range gapCases {
		gap := exploreInput{ID: eventID(), Question: tc.question, Chapter: insufficient.Chapter}
		assertResponse(request("POST", path, gap, owner), 200)
		result := awaitTurn(gap.ID, "completed")
		if result.AnswerStatus == nil || *result.AnswerStatus != "gap" || result.Answer != tc.want || string(result.Cards) != "[]" {
			t.Fatalf("untrusted empty-evidence reply: %+v", result)
		}
	}
	for question, grade := range reviewedQuestions {
		submitted := exploreInput{ID: eventID(), Question: question, Chapter: input.Chapter}
		assertResponse(request("POST", path, submitted, owner), 200)
		turn := awaitTurn(submitted.ID, "completed")
		if turn.AnswerStatus == nil || *turn.AnswerStatus != grade {
			t.Fatalf("answer status lost: %+v", turn)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(counts) != 5+len(gapCases)+len(reviewedQuestions) || counts[first.job.Run] != 2 {
		t.Fatalf("unexpected Pi dispatch counts: %+v", counts)
	}
}
