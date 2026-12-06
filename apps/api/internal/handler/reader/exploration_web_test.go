package reader

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"
	sqltest "anime-agent/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestSearchSnapshotAndAnswerCard(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	s := service{db: db}
	const work = "empty-published-work"
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, sqltest.CreateExploreIsolationWorld, work); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, sqltest.RemoveIsolationChapter, work); err != nil {
		t.Fatal(err)
	}
	for _, scope := range [][3]string{{work, "missing", ""}, {work, "", "missing"}, {"unpublished", "", ""}} {
		if _, _, err := domain.ResolveVersion(ctx, db, scope[0], scope[1], scope[2]); !errors.Is(err, pgx.ErrNoRows) {
			t.Fatalf("invalid work scope %v: %v", scope, err)
		}
	}
	version, chapter, err := domain.ResolveVersion(ctx, db, work, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if chapter != "" {
		t.Fatal("empty work resolved to a chapter")
	}
	local, err := domain.LookupAt(ctx, db, work, chapter, "", "search_evidence", "邮局", version, "")
	if err != nil || len(local) != 0 {
		t.Fatalf("expected an empty but successful lookup: %v %v", local, err)
	}
	var reader, session, storedChapter, scene string
	if err = db.QueryRow(ctx, q.FindOrCreateReader, "cards@example.invalid").Scan(&reader); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow(ctx, q.Exploration["InitialSession"], reader, work, chapter, "").Scan(&session, &storedChapter, &scene); err != nil {
		t.Fatal(err)
	}
	job := exploreJob{Work: work}
	if _, err = db.Exec(ctx, q.Exploration["Submit"], reader, work, session, eventID(), "邮局原著作者是哪位？", chapter, "", version, "", nil, nil, nil, nil, nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow(ctx, q.Exploration["Claim"], reader, work, session).Scan(&job.Run, &job.Question, &job.Chapter, &job.Scene, &job.version, &job.anchor, &job.attempt, &job.WorkTitle, &job.Edition, &job.AllowSpoilers); err != nil {
		t.Fatal(err)
	}
	card := domain.Card{ID: "web/verified", Kind: "web", Title: "公开访谈", Text: "由港口邮局投递。", Href: "https://example.org/interview", Source: "采访记录"}
	calls := 0
	search := func(want int) {
		t.Helper()
		res := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(res)
		request, disconnect := context.WithCancel(ctx)
		defer disconnect()
		c.Request = httptest.NewRequestWithContext(request, "POST", "/internal/exploration/tools", nil)
		s.searchExplorationWeb(c, job.Run, "  白帆港   邮局  ", func(searchCtx context.Context, title, edition, query string) ([]domain.Card, error) {
			calls++
			if title != job.WorkTitle || edition != job.Edition || query != "白帆港 邮局" {
				t.Fatalf("unexpected scope %q %q %q", title, edition, query)
			}
			disconnect()
			if searchCtx.Err() != nil {
				t.Fatal("detaching a reader canceled the bounded search")
			}
			replay := httptest.NewRecorder()
			retry, _ := gin.CreateTestContext(replay)
			retry.Request = httptest.NewRequest("POST", "/internal/exploration/tools", nil)
			s.searchExplorationWeb(retry, job.Run, query, func(context.Context, string, string, string) ([]domain.Card, error) {
				t.Fatal("a concurrent replay started a second lookup")
				return nil, nil
			})
			retry.Writer.WriteHeaderNow()
			if replay.Code != http.StatusAccepted || replay.Header().Get("Retry-After") == "" {
				t.Fatalf("replayed pending search: %d %s", replay.Code, replay.Body.String())
			}
			return []domain.Card{card}, nil
		})
		if res.Code != want {
			t.Fatalf("search: got %d want %d, %s", res.Code, want, res.Body.String())
		}
	}
	const secret = "answer-card-tests-only-in-isolated-db"
	t.Setenv("FOLIO_EXPLORATION_TOKEN", secret)
	progress := func(stage, token string, want int) {
		t.Helper()
		raw, err := json.Marshal(map[string]string{"turnId": job.Run, "tool": "report_progress", "query": stage})
		if err != nil {
			t.Fatal(err)
		}
		res := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(res)
		c.Request = httptest.NewRequest(http.MethodPost, "/internal/exploration/tools", strings.NewReader(string(raw)))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Request.Header.Set("Authorization", "Bearer "+token)
		s.explorationTool(c)
		c.Writer.WriteHeaderNow()
		if res.Code != want {
			t.Fatalf("progress stage: got %d want %d", res.Code, want)
		}
	}
	validToken := toolCredential(job.Run, secret)
	progress("understand", "invalid", 403)
	progress("arbitrary text", validToken, 400)
	progress("understand", validToken, 204)
	progress("understand", validToken, 204)
	search(409) // A progress event must never count as local evidence for public search.
	if _, err = db.Exec(ctx, q.Exploration["Record"], job.Run, "get_context", "邮局", []byte("[]")); err != nil {
		t.Fatal(err)
	}
	search(200)
	search(200)
	progress("check", validToken, 204)
	if calls != 1 {
		t.Fatalf("made %d provider calls", calls)
	}
	artifact := exploreArtifact{Kind: "world", Title: "白帆港", Items: []exploreArtifactItem{{Label: "邮路", Text: "由港口邮局投递。", CardIDs: []string{card.ID}}}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"answer": "由港口邮局投递。", "cardIds": []string{card.ID}, "artifact": artifact})
	}))
	defer server.Close()
	t.Setenv("KNOWLEDGE_RESEARCH_URL", server.URL)
	s.executeExploration(job)
	rows, err := db.Query(ctx, q.Exploration["Turns"], reader, work, session, nil)
	if err != nil {
		t.Fatal(err)
	}
	turns, err := pgx.CollectRows(rows, pgx.RowToStructByPos[exploreTurn])
	if err != nil || len(turns) != 1 {
		t.Fatalf("turns: %v %v", turns, err)
	}
	var saved exploreArtifact
	var research []struct {
		Status, Query string
		Cards         []domain.Card
	}
	if turns[0].Status != "completed" || json.Unmarshal(turns[0].Artifact, &saved) != nil || !saved.valid([]domain.Card{card}) ||
		json.Unmarshal(turns[0].Research, &research) != nil || len(research) != 1 || research[0].Status != "completed" || research[0].Query != "白帆港 邮局" ||
		len(research[0].Cards) != 1 || research[0].Cards[0].ID != card.ID {
		t.Fatalf("invalid stored turn: %+v", turns[0])
	}
	var process []struct{ Kind, Name string }
	if json.Unmarshal(turns[0].Process, &process) != nil || len(process) != 4 ||
		process[0].Kind != "stage" || process[0].Name != "understand" ||
		process[1].Kind != "lookup" || process[1].Name != "get_context" ||
		process[2].Kind != "lookup" || process[2].Name != "search_web" ||
		process[3].Kind != "stage" || process[3].Name != "check" {
		t.Fatalf("invalid public process: %s", turns[0].Process)
	}
	search(404)
	fallback := sourceAnswerCard(job.Question, []domain.Card{card})
	if fallback == nil || fallback.Kind != "answer" || !fallback.valid([]domain.Card{card}) || fallback.Items[0].Text != card.Text {
		t.Fatal("web reply lost its cited answer card")
	}
	artifact.Items[0].CardIDs = []string{"other-turn"}
	if artifact.valid([]domain.Card{card}) {
		t.Fatal("cross-turn citation accepted")
	}
}

func TestPublicResearchScope(t *testing.T) {
	for _, question := range []string{"我想知道原声音乐由谁作曲？", "本月有新的公开报道吗？", "Who is the director?"} {
		if !domain.PublicResearchQuestion(question) {
			t.Errorf("public question denied: %s", question)
		}
	}
	for _, question := range []string{"配乐响起时菲最终活下来了吗？", "配乐响起时，阿西莫夫为什么倒下？", "谁写配乐？她活下来了吗？", "编剧让谁拿走了那瓶药？", "制作一张角色关系卡", "这段故事里是谁演奏了那首歌？", "通过音乐猜测角色当时知道什么", "有公开报道透露结局吗？", "讲给我听", "谁才是凶手？有新闻吗？"} {
		if domain.PublicResearchQuestion(question) {
			t.Errorf("plot question allowed external search: %s", question)
		}
	}
}
