package reader

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	catalog "anime-agent/api/internal/handler/knowledge"
	packs "anime-agent/api/internal/repository/queries/companion"
	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/companion"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/testsupport"
	"anime-agent/api/internal/testsupport/knowledge"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestExplorationBrowserRestoresChapter(t *testing.T) {
	if os.Getenv("FOLIO_RUN_BROWSER_TESTS") != "1" {
		t.Skip("set FOLIO_RUN_BROWSER_TESTS=1 and install Playwright Chromium")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}

	version, _, err := domain.ResolveVersion(ctx, db, "tidepost", "", "")
	if err != nil {
		t.Fatal(err)
	}
	members, err := companion.Members(ctx, db, version)
	if err != nil {
		t.Fatal(err)
	}
	topics := func(question string) map[string]any {
		return map[string]any{"topics": []companion.Topic{{Question: question}, {Question: "哪句对白最有意思？"}, {Question: "为什么突然改主意？"}}}
	}
	var set int64
	if err = db.QueryRow(ctx, packs.StageSet, version, strings.Repeat("5", 64), companion.Manifest{Members: members}, topics("白帆港为什么让人想留下？")).Scan(&set); err != nil {
		t.Fatal(err)
	}
	for _, m := range members {
		question := "这封信要寄到哪里？"
		if m.Chapter == "last-ferry" {
			question = "末班渡船从哪儿开走？"
		}
		if _, err = db.Exec(ctx, packs.StageEpisode, set, m.Chapter, m.Episode, m.Position, question, []string{}, []string{"邮局"}, topics(question)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = db.Exec(ctx, packs.Activate, version, set); err != nil {
		t.Fatal(err)
	}

	var token string
	if err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var id string
		if err := tx.QueryRow(ctx, q.FindOrCreateReader, "browser-review@example.invalid").Scan(&id); err != nil {
			return err
		}
		var err error
		token, err = newSession(ctx, tx, id)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	var codes []string
	for _, email := range []string{"guest-work@example.invalid", "guest-role@example.invalid"} {
		code, hash, err := generateCode()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(ctx, q.IssueCode, email, hash); err != nil {
			t.Fatal(err)
		}
		codes = append(codes, code)
	}
	const guestTurns = 10
	wantChapters := append(make([]string, guestTurns+1), "last-ferry", "last-ferry", "night-courier")
	for i := 0; i <= guestTurns; i++ {
		wantChapters[i] = "night-courier"
	}
	jobs := make(chan ExplorationJob, len(wantChapters))
	runtime := NewExplorationRuntime(db, 1, exploreTestExecutor(func(ctx context.Context, t *TurnExecution) (TurnResult, error) {
		select {
		case jobs <- t.Job:
		case <-ctx.Done():
			return TurnResult{}, ctx.Err()
		}
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, t.Publish("这个细节还没法确认。", nil, nil)
	}))
	done := make(chan struct{})
	go func() { defer close(done); runtime.Run(ctx) }()
	defer func() { cancel(); <-done }()
	router := gin.New()
	Routes(router, db, runtime)
	catalog.Routes(router, db)
	roleplayFixture(t)
	api := httptest.NewServer(router)
	defer api.Close()

	browser := exec.CommandContext(ctx, "node", "../../../../web/test/exploration-browser.mjs")
	browser.Env = append(os.Environ(), "KNOWLEDGE_API_URL="+api.URL, "FOLIO_TEST_READER_TOKEN="+token, "FOLIO_TEST_WORK_CODE="+codes[0], "FOLIO_TEST_ROLE_CODE="+codes[1])
	if output, err := browser.CombinedOutput(); err != nil {
		t.Fatalf("browser: %v\n%s", err, output)
	}
	for i, chapter := range wantChapters {
		select {
		case job := <-jobs:
			if i <= guestTurns && job.ContextKind != "work" || i > guestTurns && job.ContextKind != "chapter" {
				t.Fatalf("wrong context kind %s", job.ContextKind)
			}
			if job.Chapter != chapter {
				t.Fatalf("tool dispatch chapter = %q, want %q", job.Chapter, chapter)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("missing tool dispatch for %s", chapter)
		}
	}
}

func TestExplorationBrowserStreamsAndFallsBack(t *testing.T) {
	if os.Getenv("FOLIO_RUN_BROWSER_TESTS") != "1" {
		t.Skip("set FOLIO_RUN_BROWSER_TESTS=1 and install Playwright Chromium")
	}
	a := newExplorationTestAPI(t, true)
	t.Setenv("FOLIO_EXPLORATION_STREAM_ENABLED", "")
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	steps := make(chan string, 1)
	wait := func(ctx context.Context, want string) error {
		select {
		case step := <-steps:
			if step != want {
				return errors.New("unexpected browser stream fixture step")
			}
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	executor := exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		if err := turn.Stage("compose"); err != nil {
			return TurnResult{}, err
		}
		if turn.Job.Question != "灯是谁点亮的？" {
			<-ctx.Done()
			return TurnResult{}, ctx.Err()
		}
		if err := wait(ctx, "preview"); err != nil {
			return TurnResult{}, err
		}
		const answer = "邮局的灯亮了。"
		turn.EmitPreview(answer, 0)
		if err := wait(ctx, "checkpoint"); err != nil {
			return TurnResult{}, err
		}
		tool, err := turn.BeginTool("get_context", "邮局")
		if err != nil {
			return TurnResult{}, err
		}
		card := domain.Card{ID: "lighthouse", Kind: "scene", Title: "邮局的灯", Text: answer,
			Href: "/work/tidepost/scene/unstamped-letter"}
		if err := turn.EndTool(tool.ID, []domain.Card{card}, "", "", nil); err != nil {
			return TurnResult{}, err
		}
		person := &MediaPerson{Slug: "mio", Name: "阿澪", Href: "/character/mio", Portrait: "/i/" + strings.Repeat("a", 64)}
		presentation := &CompanionPresentation{
			Media: []ExplorationMedia{{ID: "mio", Kind: "character_card", AfterParagraph: 1, CardIDs: []string{card.ID}, Person: person}},
		}
		if err := turn.Publish(answer, []domain.Card{card}, presentation); err != nil {
			return TurnResult{}, err
		}
		if err := wait(ctx, "finish"); err != nil {
			return TurnResult{}, err
		}
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, nil
	})
	runtime := NewExplorationRuntime(a.db, 2, executor)
	done := make(chan struct{})
	go func() { runtime.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	router := gin.New()
	Routes(router, a.db, runtime)
	catalog.Routes(router, a.db)
	router.POST("/internal/test/exploration-stream/:step", func(c *gin.Context) {
		select {
		case steps <- c.Param("step"):
			c.Status(204)
		default:
			c.Status(409)
		}
	})
	api := httptest.NewServer(router)
	defer api.Close()

	for _, token := range []string{a.token, ""} {
		browser := exec.CommandContext(ctx, "node", "../../../../web/test/exploration-stream-browser.mjs")
		browser.Env = append(os.Environ(), "KNOWLEDGE_API_URL="+api.URL, "FOLIO_TEST_READER_TOKEN="+token)
		if output, err := browser.CombinedOutput(); err != nil {
			t.Fatalf("browser stream guest=%t: %v\n%s", token == "", err, output)
		}
	}
}

func TestStoryBranchesBrowserContract(t *testing.T) {
	if os.Getenv("FOLIO_RUN_BROWSER_TESTS") != "1" {
		t.Skip("set FOLIO_RUN_BROWSER_TESTS=1 and install Playwright Chromium")
	}
	t.Setenv("FOLIO_STORY_RUNTIME_VARIANT", "foundation-v1")
	a := newExplorationTestAPI(t, true)
	catalog.Routes(a.router, a.db)
	session := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200)
	exploreTestResponse(t, a.request("POST", "tidepost?session="+session.SessionID, exploreInput{ID: eventID(), Question: "开头发生了什么？", Chapter: "night-courier"}), 200)
	executor := explorationExecutor{orchestrator: domain.Orchestrator{Model: fakeCompanionStream(func(_ context.Context, _, _ string, emit func(string) error) error {
		return emit("等一下，阿澪拿着信过来了。〔c1〕")
	})}}
	completeExploration(t, a, NewExplorationRuntime(a.db, 1, executor))
	api := httptest.NewServer(a.router)
	defer api.Close()
	ctx, cancel := context.WithTimeout(a.ctx, time.Minute)
	defer cancel()
	browser := exec.CommandContext(ctx, "node", "../../../../web/test/story-branches-browser.mjs")
	browser.Env = append(os.Environ(), "KNOWLEDGE_API_URL="+api.URL, "FOLIO_TEST_READER_TOKEN="+a.token,
		"FOLIO_TEST_WORK=tidepost", "FOLIO_TEST_SESSION="+session.SessionID)
	if output, err := browser.CombinedOutput(); err != nil {
		t.Fatalf("story branch browser: %v\n%s", err, output)
	}
}
