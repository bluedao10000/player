package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"anime-agent/api/internal/repository/database"
	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/testsupport"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"anime-agent/api/internal/testsupport/knowledge"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type explorationTestAPI struct {
	db            *pgxpool.Pool
	ctx           context.Context
	router        *gin.Engine
	reader, token string
}

func newExplorationTestAPI(t *testing.T, seedTidepost bool) explorationTestAPI {
	t.Helper()
	api := explorationTestAPI{db: testsupport.Database(t), ctx: context.Background(), router: gin.New()}
	t.Setenv("FOLIO_EXPLORATION_TOKEN", "")
	if seedTidepost {
		if err := knowledge.Sweep(api.ctx, api.db, "tidepost-original", true, false); err != nil {
			t.Fatal(err)
		}
	}
	if err := pgx.BeginFunc(api.ctx, api.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(api.ctx, q.FindOrCreateReader, "runtime-fixture@example.invalid").Scan(&api.reader); err != nil {
			return err
		}
		var err error
		api.token, err = newSession(api.ctx, tx, api.reader)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	Routes(api.router, api.db)
	return api
}

func (a explorationTestAPI) request(method, path string, in exploreInput) *httptest.ResponseRecorder {
	return a.readerRequest(method, "exploration/"+path, in)
}

func (a explorationTestAPI) readerRequest(method, path string, in any) *httptest.ResponseRecorder {
	data, _ := json.Marshal(in)
	req := httptest.NewRequest(method, "/api/v1/reader/"+path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+a.token)
	req.Header.Set("X-Reader-ID", a.reader)
	out := httptest.NewRecorder()
	a.router.ServeHTTP(out, req)
	return out
}

type exploreTestSnapshot struct {
	SessionID, Chapter, Scene string
	Turns                     []exploreTurn
}

func exploreTestResponse(t *testing.T, w *httptest.ResponseRecorder, want int) (out exploreTestSnapshot) {
	t.Helper()
	if w.Code != want {
		t.Fatalf("response %d, want %d: %s", w.Code, want, w.Body)
	}
	if want == 200 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func (a explorationTestAPI) submit(t *testing.T, session string) string {
	t.Helper()
	in := exploreInput{ID: eventID(), Question: "是谁来到邮局？"}
	exploreTestResponse(t, a.request("POST", "tidepost?session="+session, in), 200)
	return in.ID
}

type exploreTestState struct {
	run, engine, status, answer  string
	owner, outcome, code, policy *string
	attempt                      int
	finished, usedWeb            bool
	presentation                 *CompanionPresentation
	leaseUntil                   *time.Time
}

func (a explorationTestAPI) state(t *testing.T, id string) (out exploreTestState) {
	t.Helper()
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeRun, id).
		Scan(&out.run, &out.engine, &out.attempt, &out.owner, &out.status, &out.outcome, &out.code,
			&out.answer, &out.finished, &out.usedWeb, &out.presentation, &out.leaseUntil, &out.policy); err != nil {
		t.Fatal(err)
	}
	return out
}

func (a explorationTestAPI) exec(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := a.db.Exec(a.ctx, query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestExplorationRuntimeHashAndProjection(t *testing.T) {
	input := exploreInput{Question: "  邮局？ \n"}
	if input.requestHash() != (exploreInput{Question: "邮局？"}).requestHash() {
		t.Fatal("the question hash did not normalize whitespace")
	}
	if input.requestHash() != (exploreInput{Question: input.Question, Locale: json.RawMessage(`"ja"`)}).requestHash() {
		t.Fatal("locale changed the legacy request hash")
	}
	for _, changed := range []exploreInput{
		{Question: "渡口？"}, {Question: "邮局？", Chapter: "night-courier"},
		{Question: "邮局？", Scene: "unstamped-letter"}, {Question: "邮局？", AllowSpoilers: true},
	} {
		if input.requestHash() == changed.requestHash() {
			t.Fatalf("input changes did not change the hash: %+v", changed)
		}
	}
	card := domain.Card{ID: "receipt/scene", Kind: "scene", Text: "收到一封信"}
	presentation := &CompanionPresentation{Media: []ExplorationMedia{{
		ID: "still", Kind: "still", AfterParagraph: 1, CardIDs: []string{card.ID},
		Image: "/art/letter.webp", Href: "/work/tidepost", Caption: "收到一封信",
	}}}
	_, media, err := explorationProjection("第一段。", []domain.Card{card}, presentation, json.RawMessage("[]"), [][]domain.Card{{card}})
	if err != nil || !bytes.Contains(media, []byte(`"bindings":[],"followUps":[]`)) {
		t.Fatalf("projection: %s, %v", media, err)
	}
	altered := card
	altered.Text = "不是收据中的正文"
	if _, _, err := explorationProjection("第一段。", []domain.Card{altered}, presentation, json.RawMessage("[]"), [][]domain.Card{{card}}); err == nil {
		t.Fatal("a forged card was accepted")
	}
	if _, _, err := explorationProjection("第一段。", nil, presentation, json.RawMessage("[]"), nil); err == nil {
		t.Fatal("media referenced an unpublished card")
	}
	twoParagraphs := "\r\n第一段。\r\n继续第一段。\r\n \r\n\r\n第二段。\r\n\r\n"
	mediaItem := presentation.Media[0]
	mediaItem.AfterParagraph = 2
	presentation.Media[0] = mediaItem
	if _, _, err := explorationProjection(twoParagraphs, []domain.Card{card}, presentation, json.RawMessage("[]"), [][]domain.Card{{card}}); err != nil {
		t.Fatalf("second paragraph unavailable: %v", err)
	}
	for _, mutate := range []func(*ExplorationMedia){
		func(m *ExplorationMedia) { m.CardIDs = nil },
		func(m *ExplorationMedia) { m.ID = "" },
		func(m *ExplorationMedia) { m.Kind = "unknown" },
		func(m *ExplorationMedia) { m.AfterParagraph = 3 },
		func(m *ExplorationMedia) { m.Image = "" },
		func(m *ExplorationMedia) { m.Href = "" },
		func(m *ExplorationMedia) { m.Caption = "" },
		func(m *ExplorationMedia) { m.Kind = "character_card" },
		func(m *ExplorationMedia) { m.Kind, m.Person = "character_card", &MediaPerson{Name: "阿澪"} },
		func(m *ExplorationMedia) { m.Kind = "cast_strip" },
		func(m *ExplorationMedia) { m.Kind, m.People = "cast_strip", []MediaPerson{{Href: "/work/tidepost"}} },
	} {
		invalid := mediaItem
		mutate(&invalid)
		presentation.Media[0] = invalid
		if _, _, err := explorationProjection(twoParagraphs, []domain.Card{card}, presentation, json.RawMessage("[]"), [][]domain.Card{{card}}); err == nil {
			t.Fatalf("invalid media was accepted: %+v", invalid)
		}
	}
	for _, invalid := range []*CompanionPresentation{
		{Bindings: []AnswerBinding{{Paragraph: 1, CardIDs: []string{}}}},
		{FollowUps: []string{"接下来呢？"}},
	} {
		answer := ""
		if len(invalid.Bindings) > 0 {
			answer = "第一段。"
		}
		if _, _, err := explorationProjection(answer, nil, invalid, json.RawMessage("[]"), nil); err == nil {
			t.Fatalf("invalid presentation was accepted: %+v", invalid)
		}
	}
}

func TestExplorationRejectsInvalidLocaleBeforeWrites(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	for _, invalid := range []string{`""`, `" en"`, `"ja "`, `"EN"`, `"zh-cn"`, `"en-US"`, `"zh-Hans"`, `"fr"`, `null`, `false`, `0`, `[]`, `{}`} {
		in := exploreInput{ID: eventID(), Question: "What arrived?", Locale: json.RawMessage(invalid)}
		response := a.request("POST", "tidepost", in)
		var problem map[string]string
		if response.Code != 400 || json.Unmarshal(response.Body.Bytes(), &problem) != nil ||
			problem["code"] != "invalid_locale" || problem["error"] != "Unsupported response language." {
			t.Fatalf("locale %s: %d %s", invalid, response.Code, response.Body)
		}
	}
	var sessions, turns, used int
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeSubmissionCounts, a.reader).Scan(&sessions, &turns); err != nil || sessions != 0 || turns != 0 {
		t.Fatalf("invalid requests created sessions=%d turns=%d: %v", sessions, turns, err)
	}
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeQuota, a.reader).Scan(&used); err != nil || used != 0 {
		t.Fatalf("invalid requests reserved quota=%d: %v", used, err)
	}
}

func TestExplorationRuntimeReplayAndHistory(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	const work = "tidepost"
	initial := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200)
	session := "?session=" + initial.SessionID
	first := exploreInput{ID: eventID(), Question: "  之前发生了什么？ ", Chapter: "night-courier", Scene: "unstamped-letter", AllowSpoilers: true}
	var replies [2]*httptest.ResponseRecorder
	var group sync.WaitGroup
	for i := range replies {
		group.Go(func() {
			in := first
			if i == 1 {
				in.Locale = json.RawMessage(`"zh"`)
			}
			replies[i] = a.request("POST", work+session, in)
		})
	}
	group.Wait()
	for _, response := range replies {
		state := exploreTestResponse(t, response, 200)
		if len(state.Turns) != 1 {
			t.Fatalf("expected one replayed turn: %s", response.Body)
		}
		turn := state.Turns[0]
		if state.Chapter != initial.Chapter || state.Scene != first.Scene ||
			turn.Chapter != first.Chapter || turn.Scene != first.Scene || turn.AllowSpoilers == nil || !*turn.AllowSpoilers ||
			turn.Media == nil || len(*turn.Media) != 0 || turn.Bindings == nil || turn.FollowUps == nil || turn.StreamVersion == nil || *turn.StreamVersion != 1 ||
			turn.ResponseLocale != "zh-CN" {
			t.Fatalf("unexpected frozen response: %s", response.Body)
		}
	}
	canonical := first
	canonical.Locale = json.RawMessage(`"zh-CN"`)
	exploreTestResponse(t, a.request("POST", work+session, canonical), 200)
	conflict := first
	conflict.Locale = json.RawMessage(`"en"`)
	exploreTestResponse(t, a.request("POST", work+session, conflict), 409)
	if state := a.state(t, first.ID); state.engine != "go_v1" || state.attempt != 0 ||
		state.policy == nil || *state.policy != "companion-pack-v1" {
		t.Fatalf("unexpected queued state: %+v", state)
	}
	var used int
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeQuota, a.reader).Scan(&used); err != nil || used != 1 {
		t.Fatalf("replay quota=%d err=%v", used, err)
	}
	for _, update := range []func(*exploreInput){
		func(in *exploreInput) { in.AllowSpoilers = false },
		func(in *exploreInput) { in.Chapter = "last-ferry" },
		func(in *exploreInput) { in.Scene = "" },
		func(in *exploreInput) { in.Question = "另一个问题" },
	} {
		changed := first
		update(&changed)
		exploreTestResponse(t, a.request("POST", work+session, changed), 409)
	}

	runtime := NewExplorationRuntime(a.db, 1, nil)
	job := explTestClaim(t, a, runtime)
	if !job.AllowSpoilers || job.EffectiveScene != first.Scene || job.EffectiveChapter != first.Chapter || len(job.Members) < 2 || job.ResponseLocale != "zh-CN" {
		t.Fatalf("unexpected effective scope: %+v", job)
	}
	turn := explTestExecution(t, a, runtime, job)
	if err := turn.Publish("全集答复", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := turn.finish(a.ctx, TurnResult{Outcome: "local_answer", AnswerStatus: "full"}); err != nil {
		t.Fatal(err)
	}

	exploreTestResponse(t, a.request("POST", work+"/position"+session, exploreInput{Chapter: first.Chapter, Scene: first.Scene}), 200)
	next := exploreInput{ID: eventID(), Question: "What happened in the part I read?", Locale: json.RawMessage(`"en"`)}
	exploreTestResponse(t, a.request("POST", work+session, next), 200)
	second := a.state(t, next.ID)
	history, _, err := readExplorationHistory(a.ctx, a.db, second.run)
	if err != nil || len(history) != 0 {
		t.Fatalf("history exposed a previous spoiler turn: %v, %v", history, err)
	}
	exploreTestResponse(t, a.request("POST", work+"/position"+session, exploreInput{Chapter: "last-ferry"}), 200)
	snap := exploreTestResponse(t, a.request("POST", work+session, next), 200)
	if snap.Chapter != "last-ferry" || snap.Turns[1].Chapter != first.Chapter || snap.Turns[1].Scene != first.Scene ||
		snap.Turns[0].ResponseLocale != "zh-CN" || snap.Turns[1].ResponseLocale != "en" {
		t.Fatalf("replay used the latest position: %+v", snap)
	}
}

func TestExplorationRetryFailedTurn(t *testing.T) {
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	a := newExplorationTestAPI(t, true)
	runtime := NewExplorationRuntime(a.db, 1, nil)
	for _, guest := range []bool{false, true} {
		path := "tidepost"
		var client trialClient
		if guest {
			client = trialClient{api: a}.issue(t)
		}
		post := func(in exploreInput, status int) (response exploreTestSnapshot) {
			t.Helper()
			if !guest {
				return exploreTestResponse(t, a.request("POST", path, in), status)
			}
			body := client.call(t, "POST", "exploration/"+path, in, status)
			if status == 200 {
				if err := json.Unmarshal(body, &response); err != nil {
					t.Fatal(err)
				}
			}
			return response
		}
		in := exploreInput{ID: eventID(), Question: "谁在邮局？", ContextKind: "work"}
		opened := post(in, 200)
		path += "?session=" + opened.SessionID
		job := explTestClaim(t, a, runtime)
		if err := explTestExecution(t, a, runtime, job).finish(a.ctx, TurnResult{Outcome: "runtime_error", ErrorCode: "model_busy"}); err != nil {
			t.Fatal(err)
		}
		if post(in, 200).Turns[0].Status != "failed" {
			t.Fatal("transport replay restarted generation")
		}
		in.RetryFailed = true
		changed := in
		changed.Question += "再说一次。"
		post(changed, 409)
		changed = in
		changed.ID = eventID()
		post(changed, 409)
		for range 2 {
			snap := post(in, 200)
			if len(snap.Turns) != 1 || snap.Turns[0].Status != "running" || snap.Turns[0].ID != in.ID {
				t.Fatalf("retry: %+v", snap)
			}
		}
		next := explTestClaim(t, a, runtime)
		if next.Run != job.Run || next.Attempt != 2 {
			t.Fatalf("new operation on retry: %+v", next)
		}
		turn := explTestExecution(t, a, runtime, next)
		if err := turn.Publish("邮差。", nil, nil); err != nil {
			t.Fatal(err)
		}
		if err := turn.finish(a.ctx, TurnResult{Outcome: "local_answer", AnswerStatus: "full"}); err != nil {
			t.Fatal(err)
		}
		if post(in, 200).Turns[0].Status != "completed" {
			t.Fatal("lost durable answer")
		}
		if guest {
			var used int
			if err := a.db.QueryRow(a.ctx, q.GuestTurnsUsed, client.id).Scan(&used); err != nil || used != 1 {
				t.Fatalf("guest turns=%d err=%v", used, err)
			}
		}
	}
	var used int
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeQuota, a.reader).Scan(&used); err != nil || used != 1 {
		t.Fatalf("daily turns=%d err=%v", used, err)
	}
}

func TestExplorationCreditsAcrossSessions(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	a.exec(t, fixture.SingleFreeCredit)
	const work = "tidepost"
	initial := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200)
	second := exploreTestResponse(t, a.request("POST", work+"/sessions", exploreInput{ID: eventID()}), 200)
	paths := []string{work + "?session=" + initial.SessionID, work + "?session=" + second.SessionID}
	questions := []exploreInput{{ID: eventID(), Question: "第一条"}, {ID: eventID(), Question: "第二条"}}
	var responses [2]*httptest.ResponseRecorder
	var requests sync.WaitGroup
	for i := range paths {
		requests.Go(func() { responses[i] = a.request("POST", paths[i], questions[i]) })
	}
	requests.Wait()
	accepted, rejected := 0, 1
	if responses[1].Code == 200 {
		accepted, rejected = 1, 0
	}
	exploreTestResponse(t, responses[accepted], 200)
	if responses[rejected].Code != http.StatusPaymentRequired {
		t.Fatalf("second reservation returned %d: %s", responses[rejected].Code, responses[rejected].Body)
	}
	assertMembership := func(used int, operation string) {
		t.Helper()
		req := httptest.NewRequest("GET", "/api/v1/reader/membership", nil)
		req.Header.Set("Authorization", "Bearer "+a.token)
		req.Header.Set("X-Reader-ID", a.reader)
		response := httptest.NewRecorder()
		a.router.ServeHTTP(response, req)
		var summary struct {
			Credits, UsedMicro int
			CreditUsage        []struct {
				ID, Reason   string
				Microcredits int
			}
		}
		if err := json.Unmarshal(response.Body.Bytes(), &summary); response.Code != 200 || err != nil ||
			summary.Credits != 1 || summary.UsedMicro != used || len(summary.CreditUsage) != used/1000000 {
			t.Fatalf("unexpected membership: %d %s (%v)", response.Code, response.Body, err)
		}
		if used > 0 {
			entry := summary.CreditUsage[0]
			if entry.ID != operation || entry.Reason != "exploration" || entry.Microcredits != used {
				t.Fatalf("unexpected ledger entry: %+v", entry)
			}
		}
	}
	assertMembership(0, "")
	interrupt := strings.Replace(paths[accepted], "?", "/interrupt?", 1)
	exploreTestResponse(t, a.request("POST", interrupt, exploreInput{ID: questions[accepted].ID}), 200)
	assertMembership(0, "")

	exploreTestResponse(t, a.request("POST", paths[rejected], questions[rejected]), 200)
	runtime := NewExplorationRuntime(a.db, 1, nil)
	job := explTestClaim(t, a, runtime)
	turn := explTestExecution(t, a, runtime, job)
	if err := turn.Publish("成功回答", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := turn.finish(a.ctx, TurnResult{Outcome: "local_answer", AnswerStatus: "full"}); err != nil {
		t.Fatal(err)
	}
	exploreTestResponse(t, a.request("POST", paths[rejected], questions[rejected]), 200)
	assertMembership(1000000, a.state(t, questions[rejected].ID).run)
}

func TestExplorationRuntimeUpgradeLegacyNullRows(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	initial := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200)
	version, chapter, err := domain.ResolveVersion(a.ctx, a.db, "tidepost", initial.Chapter, initial.Scene)
	if err != nil {
		t.Fatal(err)
	}
	a.exec(t, fixture.RemoveCompanionPacksMigration)
	a.exec(t, fixture.RemoveExploreRuntimeMigration)
	id := eventID()
	a.exec(t, fixture.InsertLegacyExploreTurn, a.reader, initial.SessionID, id, version, "历史问题", chapter, initial.Scene, "历史答复", "")
	spoilerID := eventID()
	a.exec(t, fixture.InsertLegacyExploreTurn, a.reader, initial.SessionID, spoilerID, version, "全集问题", chapter, initial.Scene, "全集答复", "allow-spoilers")
	upgraded, err := database.Open(a.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var grants bool
	if err := upgraded.QueryRow(a.ctx, fixture.CompanionRolePermissions).Scan(&grants); err != nil && !errors.Is(err, pgx.ErrNoRows) || err == nil && !grants {
		t.Fatalf("migration reader_app grants: %t, %v", grants, err)
	}
	path := "tidepost?session=" + initial.SessionID
	first := exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id, Question: "历史问题"}), 200)
	if len(first.Turns) != 2 || first.Turns[0].Answer != "历史答复" || first.Turns[0].Media != nil ||
		first.Turns[0].Outcome != nil || first.Turns[0].AllowSpoilers != nil {
		t.Fatalf("legacy snapshot changed: %+v", first)
	}
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id, Question: "改过的问题"}), 409)
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id, Question: "历史问题", Locale: json.RawMessage(`"zh"`)}), 200)
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id, Question: "历史问题", Locale: json.RawMessage(`"ja"`)}), 409)
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id, Question: "历史问题", AllowSpoilers: true}), 409)
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: spoilerID, Question: "全集问题", AllowSpoilers: true}), 200)
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: spoilerID, Question: "全集问题"}), 409)
}

func TestReaderLanguagesUpgradeFrom087(t *testing.T) {
	ensureReaderAppRole(t)
	a := newExplorationTestAPI(t, true)
	initial := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200)
	version, chapter, err := domain.ResolveVersion(a.ctx, a.db, "tidepost", initial.Chapter, initial.Scene)
	if err != nil {
		t.Fatal(err)
	}
	a.exec(t, fixture.RemoveReaderLanguageMigrations)
	a.exec(t, fixture.GrantLegacyReaderLanguagePermissions)
	a.exec(t, fixture.InsertLegacyReaderPosition, a.reader)
	id := eventID()
	a.exec(t, fixture.InsertLegacyExploreTurn, a.reader, initial.SessionID, id, version, "历史问题", chapter, initial.Scene, "历史答复", "")
	for range 2 {
		upgraded, err := database.Open(a.ctx)
		if err != nil {
			t.Fatal(err)
		}
		upgraded.Close()
	}
	var grants bool
	if err := a.db.QueryRow(a.ctx, fixture.CompanionRolePermissions).Scan(&grants); err != nil || !grants {
		t.Fatalf("migration reader_app grants: %t, %v", grants, err)
	}
	config := a.db.Config()
	config.ConnConfig.RuntimeParams["role"] = "reader_app"
	restricted, err := pgxpool.NewWithConfig(a.ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restricted.Close)
	if err := restricted.QueryRow(a.ctx, fixture.ReaderAppUsesColumnPermissions).Scan(&grants); err != nil || !grants {
		t.Fatalf("restricted reader_app connection: %t, %v", grants, err)
	}
	a.db, a.router = restricted, gin.New()
	Routes(a.router, a.db)
	t.Setenv("FOLIO_READER_AI_QUOTA", "disabled")

	state := a.libraryState(t)
	if len(state.Positions) != 1 {
		t.Fatalf("missing legacy position: %+v", state)
	}
	position := state.Positions[0]
	if position.TitleLang != "zh-CN" || position.WorkLang != "zh-CN" || position.ExcerptLang != "zh-CN" ||
		position.RecordedAt != 1234 || position.Anchor != "passage-letter" || position.Excerpt != "邮局的灯亮了。" {
		t.Fatalf("legacy progress changed: %+v", position)
	}
	path := "tidepost?session=" + initial.SessionID
	snapshot := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200)
	if len(snapshot.Turns) != 1 || snapshot.Turns[0].ResponseLocale != "zh-CN" || snapshot.Turns[0].Answer != "历史答复" {
		t.Fatalf("legacy answer changed: %+v", snapshot)
	}
	input := exploreInput{ID: eventID(), Question: "Who came to the post office?", Locale: json.RawMessage(`"en"`)}
	snapshot = exploreTestResponse(t, a.request("POST", path, input), 200)
	if len(snapshot.Turns) != 2 || snapshot.Turns[1].ID != input.ID || snapshot.Turns[1].ResponseLocale != "en" {
		t.Fatalf("restricted submit: %+v", snapshot)
	}
	job := explTestClaim(t, a, NewExplorationRuntime(a.db, 1, nil))
	if job.ClientID != input.ID || job.ResponseLocale != "en" {
		t.Fatalf("restricted claim: %+v", job)
	}
	a.checkRestrictedProgress(t, position)
}

func ensureReaderAppRole(t *testing.T) {
	t.Helper()
	dsn := os.Getenv("KNOWLEDGE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set KNOWLEDGE_TEST_DATABASE_URL for PostgreSQL integration")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(ctx) })
	var exists bool
	if err := admin.QueryRow(ctx, fixture.ReaderAppRoleExists).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	if !exists {
		if _, err := admin.Exec(ctx, fixture.CreateReaderAppRole); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := admin.Exec(ctx, fixture.DropReaderAppRole); err != nil {
				t.Error(err)
			}
		})
	}
}

func TestExplorationRuntimeFrozenAcceptance(t *testing.T) {
	a := newExplorationTestAPI(t, false)
	a.exec(t, fixture.SeedOpsSyncRuns)
	a.exec(t, fixture.SeedOpsWorlds)
	a.exec(t, fixture.SeedCompletenessExamples)
	const work = "cowboy-bebop-tv"
	var version int64
	if err := a.db.QueryRow(a.ctx, fixture.CowboyPublishedVersion).Scan(&version); err != nil {
		t.Fatal(err)
	}
	a.exec(t, fixture.ExploreSameEpisodeChapter, version)
	a.exec(t, fixture.ExploreSiblingEvidence, version)
	input := exploreInput{ID: eventID(), Question: "已经发布了什么？", Chapter: "cb-chapter-2", AllowSpoilers: true}
	exploreTestResponse(t, a.request("POST", work, input), 200)
	r := NewExplorationRuntime(a.db, 1, nil)
	job := explTestClaim(t, a, r)
	var native, extension *int64
	for _, member := range job.Members {
		if member.Chapter == "cb-chapter-2" && member.Episode != nil && *member.Episode == 10 {
			native = member.AcceptanceID
		}
		if member.Chapter == "phase2-extension-10" && member.Episode != nil && *member.Episode == 10 {
			extension = member.AcceptanceID
		}
	}
	if native == nil || extension == nil || *native != *extension {
		t.Fatalf("whole scope failed to freeze same-numbered members: %+v", job.Members)
	}
	a.exec(t, fixture.ReplaceExploreAcceptance)
	if err := job.validateScope(a.ctx, a.db); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("publication drift was accepted: %v", err)
	}
	execution := explTestExecution(t, a, r, job)
	result, err := execution.run(exploreTestExecutor(func(context.Context, *TurnExecution) (TurnResult, error) {
		t.Error("executor received a scope with a replaced publication")
		return TurnResult{}, nil
	}))
	if err == nil || result.ErrorCode != "scope_changed" {
		t.Fatalf("publication drift was accepted: %+v %v", result, err)
	}
}

type exploreTestExecutor func(context.Context, *TurnExecution) (TurnResult, error)

func (f exploreTestExecutor) Execute(ctx context.Context, run *TurnExecution) (TurnResult, error) {
	return f(ctx, run)
}

func explTestClaim(t *testing.T, a explorationTestAPI, r *ExplorationRuntime) ExplorationJob {
	t.Helper()
	rows, err := a.db.Query(a.ctx, q.GoClaim, r.owner, 1)
	if err != nil {
		t.Fatal(err)
	}
	job, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[ExplorationJob])
	if err != nil {
		t.Fatal(err)
	}
	return job
}

func explTestExecution(t *testing.T, a explorationTestAPI, r *ExplorationRuntime, job ExplorationJob) *TurnExecution {
	t.Helper()
	ctx, cancel := context.WithCancel(a.ctx)
	t.Cleanup(cancel)
	return &TurnExecution{Job: job, db: a.db, owner: r.owner, key: job.key(), ctx: ctx, cancel: cancel}
}

func explTestWait[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for an exploration worker")
		var zero T
		return zero
	}
}

func TestExplorationRuntimeTwoWorkersAndStop(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	session := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200).SessionID
	id := a.submit(t, session)

	req := httptest.NewRequest("POST", "/internal/exploration/tools", nil)
	response := httptest.NewRecorder()
	a.router.ServeHTTP(response, req)
	if response.Code != 404 {
		t.Fatalf("retired tool callback returned %d", response.Code)
	}
	type started struct {
		turn    *TurnExecution
		receipt ExplorationToolReceipt
	}
	attempts := make(chan started, 2)
	canceled := make(chan error, 2)
	var executions atomic.Int32
	executor := exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		executions.Add(1)
		receipt, err := turn.BeginTool("get_context", "邮局")
		if err != nil {
			canceled <- err
			return TurnResult{}, err
		}
		attempts <- started{turn, receipt}
		<-ctx.Done()
		canceled <- ctx.Err()
		return TurnResult{}, ctx.Err()
	})
	ownerCtx, stop := context.WithCancel(a.ctx)
	listenCtx, stopListening := context.WithCancel(ownerCtx)
	config := a.db.Config()
	listenerName := "explore-stop-" + id
	config.ConnConfig.RuntimeParams["application_name"] = listenerName
	workerDB, err := pgxpool.NewWithConfig(a.ctx, config)
	if err != nil {
		stop()
		t.Fatal(err)
	}
	t.Cleanup(workerDB.Close)
	workers := []*ExplorationRuntime{
		NewExplorationRuntime(workerDB, 1, executor),
		NewExplorationRuntime(workerDB, 1, executor),
	}
	var runners sync.WaitGroup
	for _, worker := range workers {
		runners.Go(func() { worker.listen(listenCtx) })
	}
	t.Cleanup(func() {
		stop()
		runners.Wait()
		for _, worker := range workers {
			worker.workers.Wait()
		}
	})
	listenerWait, cancel := context.WithTimeout(a.ctx, 5*time.Second)
	defer cancel()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		var listening int
		if err := a.db.QueryRow(listenerWait, fixture.ExploreRuntimeListeners, listenerName, q.ListenExplorationStop).Scan(&listening); err != nil {
			t.Fatal(err)
		}
		if listening == len(workers) {
			break
		}
		select {
		case <-tick.C:
		case <-listenerWait.Done():
			t.Fatal("workers did not start listening for Stop")
		}
	}

	// Claim concurrently with only the listeners running, so the cancellation
	// cannot come from the active-state scan.
	var claims sync.WaitGroup
	for _, worker := range workers {
		claims.Go(func() { worker.claim(ownerCtx) })
	}
	claims.Wait()
	first := explTestWait(t, attempts)
	path := "tidepost/interrupt?session=" + session
	deadline := time.NewTimer(500 * time.Millisecond)
	defer deadline.Stop()
	stopped := make(chan *httptest.ResponseRecorder, 1)
	go func() { stopped <- a.request("POST", path, exploreInput{ID: id}) }()
	select {
	case err := <-canceled:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("remote Stop did not cancel execution: %v", err)
		}
	case <-deadline.C:
		t.Fatal("LISTEN/NOTIFY did not cancel execution within 500ms")
	}
	snap := exploreTestResponse(t, explTestWait(t, stopped), 200)
	if retry := exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id}), 200); snap.Turns[0].Status != "interrupted" || retry.Turns[0].Status != "interrupted" {
		t.Fatalf("Stop responses: %+v / %+v", snap, retry)
	}
	state := a.state(t, id)
	if state.attempt != 1 || state.owner != nil || !state.finished || state.answer != "" || executions.Load() != 1 {
		t.Fatalf("unexpected stopped state or duplicate claim: %+v executions=%d", state, executions.Load())
	}
	var status, code string
	var finished bool
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeReceipt, first.receipt.ID).Scan(&status, &code, &finished); err != nil ||
		status != "failed" || code != "cancelled" || !finished {
		t.Fatalf("Stop did not close the tool: %s %s %t %v", status, code, finished, err)
	}
	if err := first.turn.finish(a.ctx, TurnResult{Outcome: "no_evidence"}); !errors.Is(err, ErrExplorationLeaseLost) {
		t.Fatalf("late Finish returned %v", err)
	}

	// With the notification deliberately omitted, the active-state scan still cancels the execution.
	stopListening()
	runners.Wait()
	for _, worker := range workers {
		runners.Go(func() { worker.Run(ownerCtx) })
	}
	nextID := a.submit(t, session)
	next := explTestWait(t, attempts)
	var run, engine string
	if err := a.db.QueryRow(a.ctx, q.Exploration["Interrupt"], a.reader, "tidepost", session, nextID).Scan(&run, &engine, nil); err != nil ||
		run != next.turn.Job.Run || engine != "go_v1" {
		t.Fatalf("fixture interruption failed: %s %s %v", run, engine, err)
	}
	if err := explTestWait(t, canceled); !errors.Is(err, context.Canceled) {
		t.Fatalf("active-state scan did not cancel execution: %v", err)
	}
}

func TestExplorationRuntimeTakeoverAndFinishRace(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	session := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200).SessionID
	input := exploreInput{ID: eventID(), Question: "邮局的记录是什么？", AllowSpoilers: true}
	exploreTestResponse(t, a.request("POST", "tidepost?session="+session, input), 200)
	id := input.ID
	first, second := NewExplorationRuntime(a.db, 1, nil), NewExplorationRuntime(a.db, 1, nil)
	old := explTestExecution(t, a, first, explTestClaim(t, a, first))
	card := domain.Card{ID: "web/fixture", Kind: "web", Text: "已确认的记录"}
	progressCard := domain.Card{ID: "progress/fixture", Kind: "scene", Text: "进度已更新"}
	progress, err := json.Marshal([]domain.Card{progressCard})
	if err != nil {
		t.Fatal(err)
	}
	a.exec(t, fixture.ExploreRuntimeProgressReceipt, old.Job.Run, old.Job.Attempt, progress)
	if err := old.Publish("旧进度不能当作证据", []domain.Card{progressCard}, nil); err == nil {
		t.Fatal("progress receipt was accepted as evidence")
	}
	local, err := old.BeginTool("get_context", "邮局")
	if err != nil {
		t.Fatal(err)
	}
	if err := old.EndTool(local.ID, nil, "", "", nil); err != nil {
		t.Fatal(err)
	}
	if err := old.EndTool(local.ID, nil, "", "", nil); !errors.Is(err, ErrExplorationReceiptNotOpen) || old.ctx.Err() != nil {
		t.Fatalf("duplicate EndTool returned %v with execution context %v", err, old.ctx.Err())
	}
	before := a.state(t, id)
	tag, err := a.db.Exec(a.ctx, q.GoRenew, old.Job.Run, old.Job.Attempt, first.owner)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("could not renew the active lease: %v %v", tag, err)
	}
	after := a.state(t, id)
	if before.leaseUntil == nil || after.leaseUntil == nil || !after.leaseUntil.After(*before.leaseUntil) ||
		after.owner == nil || before.owner == nil || *after.owner != *before.owner || after.attempt != before.attempt {
		t.Fatalf("renewal changed ownership or failed to extend the lease: %+v / %+v", before, after)
	}
	web, err := old.BeginTool("search_web", "邮局  记录")
	if err != nil {
		t.Fatal(err)
	}
	if err := old.EndTool(web.ID, []domain.Card{card}, "", "", nil); err != nil {
		t.Fatal(err)
	}
	pending, err := old.BeginTool("search_web", "另一条查询")
	if err != nil {
		t.Fatal(err)
	}
	if state := a.state(t, id); !state.usedWeb {
		t.Fatal("fresh web dispatch did not mark web use")
	}
	a.exec(t, fixture.ExploreRuntimeAbandonedPresentation, old.Job.Run)
	a.exec(t, fixture.ExpireExploreRuntimeLease, old.Job.Run)
	active := explTestExecution(t, a, second, explTestClaim(t, a, second))
	if active.Job.Run != old.Job.Run || active.Job.Attempt != 2 {
		t.Fatalf("takeover: %+v", active.Job)
	}
	if state := a.state(t, id); state.usedWeb || state.presentation == nil || len(state.presentation.FollowUps) != 0 {
		t.Fatalf("takeover retained the abandoned web flag or presentation: %+v", state)
	}
	if err := active.Publish("旧收据不能直接引用", []domain.Card{card}, nil); err == nil {
		t.Fatal("a previous attempt's evidence was accepted before reattaching it")
	}
	if err := old.EndTool(pending.ID, nil, "", "", nil); !errors.Is(err, ErrExplorationLeaseLost) || old.ctx.Err() == nil {
		t.Fatalf("late EndTool did not lose and cancel the lease: %v / %v", err, old.ctx.Err())
	}
	var status, code string
	var finished bool
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeReceipt, pending.ID).Scan(&status, &code, &finished); err != nil ||
		status != "failed" || code != "worker_lost" || !finished {
		t.Fatalf("takeover did not close the old tool: %s %s %t %v", status, code, finished, err)
	}
	local, err = active.BeginTool("get_context", "邮局")
	if err != nil {
		t.Fatal(err)
	}
	if err := active.EndTool(local.ID, nil, "", "", nil); err != nil {
		t.Fatal(err)
	}
	reused, err := active.BeginTool("search_web", "  邮局 记录 ")
	if err != nil || reused.Dispatch || reused.Status != "completed" || reused.ID != web.ID {
		t.Fatalf("web snapshot reuse: %+v %v", reused, err)
	}
	if err := active.Publish("已证实的正文", []domain.Card{card}, nil); err != nil {
		t.Fatal(err)
	}
	if state := a.state(t, id); !state.usedWeb {
		t.Fatal("reattaching completed web evidence did not mark web use")
	}

	start := make(chan struct{})
	stopped := make(chan *httptest.ResponseRecorder, 1)
	complete := make(chan error, 1)
	go func() {
		<-start
		stopped <- a.request("POST", "tidepost/interrupt?session="+session, exploreInput{ID: id})
	}()
	go func() {
		<-start
		complete <- active.finish(a.ctx, TurnResult{Outcome: "web_fallback", AnswerStatus: "full"})
	}()
	close(start)
	response := exploreTestResponse(t, explTestWait(t, stopped), 200)
	finishErr := explTestWait(t, complete)
	final := a.state(t, id)
	if final.status != response.Turns[0].Status || !final.finished || final.owner != nil || final.answer != "已证实的正文" ||
		(final.status == "completed" && finishErr != nil) ||
		(final.status == "interrupted" && !errors.Is(finishErr, ErrExplorationLeaseLost)) ||
		(final.status != "completed" && final.status != "interrupted") {
		t.Fatalf("Stop/Finish race: %+v finish=%v response=%+v", final, finishErr, response)
	}
	late := explTestExecution(t, a, second, active.Job)
	if err := late.Publish("已证实的正文", []domain.Card{card}, &CompanionPresentation{}); !errors.Is(err, ErrExplorationLeaseLost) {
		t.Fatalf("late presentation update: %v", err)
	}

	localInput := input
	localInput.ID = eventID()
	exploreTestResponse(t, a.request("POST", "tidepost?session="+session, localInput), 200)
	abandoned := explTestExecution(t, a, first, explTestClaim(t, a, first))
	local, err = abandoned.BeginTool("get_context", "邮局")
	if err != nil {
		t.Fatal(err)
	}
	if err := abandoned.EndTool(local.ID, nil, "", "", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := abandoned.BeginTool("search_web", "另一轮查询"); err != nil {
		t.Fatal(err)
	}
	if state := a.state(t, localInput.ID); !state.usedWeb {
		t.Fatal("first attempt did not mark web use")
	}
	a.exec(t, fixture.ExpireExploreRuntimeLease, abandoned.Job.Run)
	localTurn := explTestExecution(t, a, second, explTestClaim(t, a, second))
	if err := localTurn.Publish("仅用本地资料。", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := localTurn.finish(a.ctx, TurnResult{Outcome: "local_answer", AnswerStatus: "full"}); err != nil {
		t.Fatal(err)
	}
	if state := a.state(t, localInput.ID); state.attempt != 2 || state.status != "completed" || state.usedWeb {
		t.Fatalf("local answer inherited an abandoned web dispatch: %+v", state)
	}

	for _, publish := range []bool{true, false} {
		failedID := a.submit(t, session)
		lost := explTestExecution(t, a, first, explTestClaim(t, a, first))
		if publish {
			if err := lost.Publish("第一句。", nil, nil); err != nil {
				t.Fatal(err)
			}
		} else {
			a.exec(t, fixture.ExpireExploreRuntimeLease, lost.Job.Run)
			lost = explTestExecution(t, a, second, explTestClaim(t, a, second))
		}
		a.exec(t, fixture.ExpireExploreRuntimeLease, lost.Job.Run)
		a.exec(t, q.GoRecoverLost)
		outcome := a.state(t, failedID)
		if outcome.status != "failed" || outcome.code == nil || *outcome.code != "worker_lost" ||
			outcome.outcome == nil || *outcome.outcome != "runtime_error" || outcome.owner != nil || !outcome.finished {
			t.Fatalf("expired execution was not finalized: %+v", outcome)
		}
	}
}
