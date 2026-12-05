package reader

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"
	"time"

	catalog "anime-agent/api/internal/handler/knowledge"
	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"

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

	jobs := make(chan exploreJob, 8)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var job exploreJob
		if err := json.NewDecoder(r.Body).Decode(&job); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		jobs <- job
		json.NewEncoder(w).Encode(map[string]any{"answer": "本地测试回答", "cardIds": []string{}})
	}))
	defer agent.Close()
	t.Setenv("KNOWLEDGE_RESEARCH_URL", agent.URL)
	t.Setenv("FOLIO_EXPLORATION_TOKEN", "browser-test-exploration-callback-token")
	router := gin.New()
	Routes(router, db)
	catalog.Routes(router, db)
	api := httptest.NewServer(router)
	defer api.Close()

	browser := exec.CommandContext(ctx, "node", "../../../../web/test/exploration-browser.mjs")
	browser.Env = append(os.Environ(), "KNOWLEDGE_API_URL="+api.URL, "FOLIO_TEST_READER_TOKEN="+token)
	if output, err := browser.CombinedOutput(); err != nil {
		t.Fatalf("browser: %v\n%s", err, output)
	}
	for _, chapter := range []string{"last-ferry", "last-ferry", "night-courier"} {
		select {
		case job := <-jobs:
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
		person := &MediaPerson{Slug: "mio", Name: "阿澪", Href: "/work/tidepost"}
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

	browser := exec.CommandContext(ctx, "node", "../../../../web/test/exploration-stream-browser.mjs")
	browser.Env = append(os.Environ(), "KNOWLEDGE_API_URL="+api.URL, "FOLIO_TEST_READER_TOKEN="+a.token)
	if output, err := browser.CombinedOutput(); err != nil {
		t.Fatalf("browser stream: %v\n%s", err, output)
	}
}
