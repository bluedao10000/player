package reader

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"
	"time"

	catalog "anime-agent/api/internal/handler/knowledge"
	q "anime-agent/api/internal/repository/queries/reader"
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
