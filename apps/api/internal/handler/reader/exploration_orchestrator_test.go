package reader

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"anime-agent/api/internal/service/aiprovider"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/modelusage"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
)

const localExcerpt = "信封上写着“交给明早还记得海的人”。"

type legacyExploreTransport func(*http.Request) (*http.Response, error)

func (f legacyExploreTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestExplorationOrchestratorTrimsLegacyAgentURL(t *testing.T) {
	t.Setenv("FOLIO_EXPLORATION_TOKEN", strings.Repeat("t", 32))
	t.Setenv("FOLIO_LEGACY_EXPLORATION_URL", " \t http://legacy-exploration:4312/// \n")
	previous := explorationClient
	t.Cleanup(func() { explorationClient = previous })
	explorationClient = &http.Client{Transport: legacyExploreTransport(func(req *http.Request) (*http.Response, error) {
		if got := req.URL.String(); got != "http://legacy-exploration:4312/internal/exploration/interrupt" {
			t.Errorf("legacy agent URL = %q", got)
		}
		return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody}, nil
	})}
	response, err := callExploreAgent(context.Background(), "/interrupt", nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
}

func configuredExploration(t *testing.T, a explorationTestAPI, gateway *httptest.Server) explorationExecutor {
	t.Helper()
	t.Setenv("EXPLORATION_MODEL_BASE_URL", gateway.URL+"/v1")
	t.Setenv("EXPLORATION_MODEL_MODEL", "fixture-requested")
	t.Setenv("EXPLORATION_MODEL_API", "responses")
	t.Setenv("EXPLORATION_MODEL_REASONING_EFFORT", "low")
	t.Setenv("EXPLORATION_MODEL_TEMPERATURE", "0.7")
	model, err := aiprovider.StreamConfig("EXPLORATION_MODEL")
	if err != nil {
		t.Fatal(err)
	}
	model.Purpose = "content"
	model.Record = func(ctx context.Context, e modelusage.Event) error { return modelusage.Save(ctx, a.db, e) }
	return NewExplorationExecutor(model).(explorationExecutor)
}

func modelFrames(w http.ResponseWriter, excerpt string, complete bool) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Request-ID", "fixture-request")
	raw, _ := json.Marshal(map[string]string{"type": "response.output_text.delta", "delta": excerpt + "\n"})
	fmt.Fprintf(w, "data: %s\n\n", raw)
	if complete {
		fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"fixture-response\",\"model\":\"fixture-resolved\",\"usage\":{\"input_tokens\":12,\"output_tokens\":4}}}\n\n")
	}
	w.(http.Flusher).Flush()
}

func completeExploration(t *testing.T, a explorationTestAPI, rt *ExplorationRuntime) ExplorationJob {
	t.Helper()
	job := explTestClaim(t, a, rt)
	turn := explTestExecution(t, a, rt, job)
	result, err := turn.run(rt.executor)
	if err != nil {
		t.Fatalf("execute: result=%+v error=%v", result, err)
	}
	if err := turn.finish(a.ctx, result); err != nil {
		t.Fatal(err)
	}
	return job
}

func TestExplorationOrchestratorLocalGroundingAndHistory(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	var calls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct{ Input []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		} else {
			payload := request.Input[len(request.Input)-1].Content
			call := calls.Add(1)
			if strings.Contains(payload, "全范围的对话夹具") || strings.Contains(payload, "湿透的童鞋") {
				t.Errorf("wider history or future evidence reached model: %s", payload)
			}
			if (call == 2) != strings.Contains(payload, "\"history\":") || !strings.Contains(payload, localExcerpt) {
				t.Errorf("unexpected synthesis input: %s", payload)
			}
		}
		modelFrames(w, localExcerpt, true)
	}))
	defer gateway.Close()
	executor := configuredExploration(t, a, gateway)
	runtime := NewExplorationRuntime(a.db, 1, executor)
	session := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200).SessionID
	path := "tidepost?session=" + session
	wider := exploreInput{ID: eventID(), Question: "全范围的对话夹具", Chapter: "night-courier", AllowSpoilers: true}
	exploreTestResponse(t, a.request("POST", path, wider), 200)
	widerJob := explTestClaim(t, a, runtime)
	widerTurn := explTestExecution(t, a, runtime, widerJob)
	if err := widerTurn.Publish("全范围的对话夹具", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := widerTurn.finish(a.ctx, TurnResult{Outcome: "local_answer", AnswerStatus: "limited"}); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		in := exploreInput{ID: eventID(), Question: "信封上写着什么？", Chapter: "night-courier"}
		exploreTestResponse(t, a.request("POST", path, in), 200)
		job := completeExploration(t, a, runtime)
		snap := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200)
		turn := snap.Turns[i+1]
		var cards []domain.Card
		if err := json.Unmarshal(turn.Cards, &cards); err != nil || len(cards) != 1 || !strings.Contains(cards[0].ID, "inscription") {
			t.Fatalf("expected verified source card, got %s / %v", turn.Cards, err)
		}
		if turn.Status != "completed" || *turn.Outcome != "local_answer" || *turn.AnswerStatus != "limited" || turn.Answer != localExcerpt ||
			turn.Bindings == nil || len(*turn.Bindings) != 1 || (*turn.Bindings)[0].CardIDs[0] != cards[0].ID || *turn.UsedWeb {
			t.Fatalf("unexpected answer: %+v", turn)
		}
		var outcome, request, response, resolved, effort, temperature string
		var inputTokens, outputTokens int
		err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeModelCall, job.Run+"/1").
			Scan(&outcome, &request, &response, &resolved, &inputTokens, &outputTokens, &effort, &temperature)
		if err != nil || outcome != "ok" || request != "fixture-request" || response != "fixture-response" || resolved != "fixture-resolved" ||
			inputTokens != 12 || outputTokens != 4 || effort != "low" || temperature != "0.7" {
			t.Fatalf("unexpected metering %q %q %q %q %d %d %q %q: %v", outcome, request, response, resolved, inputTokens, outputTokens, effort, temperature, err)
		}
	}
}

func TestExplorationOrchestratorReusesWebSnapshot(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	var models, searches atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if models.Add(1) == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		modelFrames(w, "导演：示例导演", true)
	}))
	defer gateway.Close()
	executor := configuredExploration(t, a, gateway)
	executor.search = func(ctx context.Context, title, edition, query string) ([]domain.Card, error) {
		searches.Add(1)
		if title != "潮汐邮局" || edition == "" || query != "导演是谁" {
			t.Errorf("incorrect web scope: %q %q %q", title, edition, query)
		}
		return []domain.Card{
			{ID: "web/director", Kind: "web", Title: "网页含未来剧情", Text: "导演：示例导演；简介：未来剧情", Href: "https://bgm.tv/subject/2147483647", Image: "https://example.test/future.webp"},
			{ID: "web/wiki", Kind: "web", Title: "未来剧情", Text: "未来剧情不能出现在卡片中", Href: "https://example.test/wiki"},
		}, nil
	}
	runtime := NewExplorationRuntime(a.db, 1, executor)
	in := exploreInput{ID: eventID(), Question: "导演是谁？", Chapter: "night-courier"}
	snap := exploreTestResponse(t, a.request("POST", "tidepost", in), 200)
	first := explTestClaim(t, a, runtime)
	execution := explTestExecution(t, a, runtime, first)
	result, err := execution.run(runtime.executor)
	if err == nil || result.ErrorCode != "model_busy" {
		t.Fatalf("first dispatch: %+v / %v", result, err)
	}
	a.exec(t, fixture.ExpireExploreRuntimeLease, first.Run)
	second := completeExploration(t, a, runtime)
	final := exploreTestResponse(t, a.request("GET", "tidepost?session="+snap.SessionID, exploreInput{}), 200)
	turn := final.Turns[0]
	if second.Attempt != 2 || searches.Load() != 1 || models.Load() != 2 || turn.Status != "completed" || *turn.Outcome != "web_fallback" ||
		!*turn.UsedWeb || turn.Answer != "导演：示例导演" || !strings.Contains(string(turn.Cards), "web/director") ||
		strings.Contains(string(turn.Cards), "未来剧情") || strings.Contains(string(turn.Cards), "future.webp") {
		t.Fatalf("search counts %d/%d, turn %+v, cards %s", searches.Load(), models.Load(), turn, turn.Cards)
	}
	rows, err := a.db.Query(a.ctx, fixture.ExploreRuntimeTools, second.Run)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	webReceipts, lookups := 0, 0
	for rows.Next() {
		var tool, status, raw, code string
		var attempt int
		var finished bool
		if err := rows.Scan(&tool, &status, &raw, &attempt, &code, &finished); err != nil {
			t.Fatal(err)
		}
		if !finished || code != "" {
			t.Fatalf("unfinished or failed tool receipt: %s %s %q", tool, status, code)
		}
		switch tool {
		case "get_context":
			lookups++
		case "search_web":
			webReceipts++
			if status != "completed" || attempt != 2 || strings.Contains(raw, "未来剧情") {
				t.Fatalf("unexpected snapshot: %s attempt %d cards %s", status, attempt, raw)
			}
		}
	}
	if rows.Err() != nil || webReceipts != 1 || lookups != 2 {
		t.Fatalf("web receipts=%d local lookups=%d err=%v", webReceipts, lookups, rows.Err())
	}
}

func TestExplorationOrchestratorGapAndSearchFailure(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	executor := explorationExecutor{search: func(context.Context, string, string, string) ([]domain.Card, error) {
		return nil, nil
	}}
	for _, test := range []struct {
		question, want string
		allowSpoilers  bool
	}{
		{"最后一集阿澪找到了什么？", "spoiler_blocked", false},
		{"有哪些最新消息？", "scope_consent_required", false},
		{"卡兹布星球的锆石密码是多少？", "no_evidence", false},
		{"卡兹布星球的锆石密码是多少？", "no_evidence", true},
	} {
		in := exploreInput{ID: eventID(), Question: test.question, Chapter: "night-courier", AllowSpoilers: test.allowSpoilers}
		exploreTestResponse(t, a.request("POST", "tidepost", in), 200)
		completeExploration(t, a, NewExplorationRuntime(a.db, 1, executor))
		got := a.state(t, in.ID)
		if got.status != "completed" || *got.outcome != test.want || got.answer == "" || strings.Contains(got.answer, "末班渡船") ||
			got.usedWeb != test.allowSpoilers {
			t.Fatalf("unexpected gap %+v", got)
		}
	}
	executor.search = func(context.Context, string, string, string) ([]domain.Card, error) {
		return nil, errors.New("fixture unavailable")
	}
	rt := NewExplorationRuntime(a.db, 1, executor)
	in := exploreInput{ID: eventID(), Question: "导演是谁？", Chapter: "night-courier"}
	exploreTestResponse(t, a.request("POST", "tidepost", in), 200)
	turn := explTestExecution(t, a, rt, explTestClaim(t, a, rt))
	result, err := turn.run(rt.executor)
	if err == nil || result.ErrorCode != "search_unavailable" {
		t.Fatalf("search failure reported as %+v / %v", result, err)
	}
}

func TestExplorationOrchestratorStopCancelsModelAndPreservesPrefix(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	upstreamClosed := make(chan struct{})
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		modelFrames(w, localExcerpt, false)
		<-r.Context().Done()
		close(upstreamClosed)
	}))
	defer gateway.Close()
	runtime := NewExplorationRuntime(a.db, 1, configuredExploration(t, a, gateway))
	ctx, cancel := context.WithCancel(a.ctx)
	done := make(chan struct{})
	go func() { defer close(done); runtime.Run(ctx) }()
	defer func() { cancel(); <-done }()
	in := exploreInput{ID: eventID(), Question: "信封上写着什么？", Chapter: "night-courier"}
	snap := exploreTestResponse(t, a.request("POST", "tidepost", in), 200)
	deadline := time.Now().Add(5 * time.Second)
	for a.state(t, in.ID).answer != localExcerpt {
		if time.Now().After(deadline) {
			t.Fatal("model prefix never reached PostgreSQL")
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Setenv("FOLIO_EXPLORATION_TOKEN", strings.Repeat("t", 32))
	router := gin.New()
	router.GET("/internal/health/exploration", ExplorationHealth(a.db, runtime))
	health := httptest.NewRequest(http.MethodGet, "/internal/health/exploration", nil)
	health.Header.Set("Authorization", "Bearer "+strings.Repeat("t", 32))
	metrics := httptest.NewRecorder()
	router.ServeHTTP(metrics, health)
	var summary explorationHealth
	if err := json.Unmarshal(metrics.Body.Bytes(), &summary); err != nil || metrics.Code != 200 || summary.Active != 1 ||
		summary.RunningGoTurns != 1 || !summary.ExecutorConfigured {
		t.Fatalf("active worker health: %d %s (%v)", metrics.Code, metrics.Body, err)
	}
	exploreTestResponse(t, a.request("POST", "tidepost/interrupt?session="+snap.SessionID, exploreInput{ID: in.ID}), 200)
	explTestWait(t, upstreamClosed)
	stopped := a.state(t, in.ID)
	if stopped.status != "interrupted" || stopped.outcome != nil || stopped.answer != localExcerpt || !stopped.finished {
		t.Fatalf("stop lost prefix or terminal fencing: %+v", stopped)
	}
	cancel()
	explTestWait(t, done)
	assertExplorationModelOutcome(t, a, stopped.run, stopped.attempt, "unknown")
}

func assertExplorationModelOutcome(t *testing.T, a explorationTestAPI, run string, attempt int, want string) {
	t.Helper()
	var outcome string
	var finished bool
	subject := fmt.Sprintf("%s/%d", run, attempt)
	if err := a.db.QueryRow(a.ctx, fixture.ExploreRuntimeModelOutcome, subject).Scan(&outcome, &finished); err != nil || outcome != want || !finished {
		t.Fatalf("model call %s outcome=%q finished=%t err=%v, want finished %q", subject, outcome, finished, err, want)
	}
}

func TestExplorationOrchestratorPersistsStreamFailureReceipts(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	for _, test := range []struct {
		name, terminalFrame, outcome string
	}{
		{"truncated", "", "unknown"},
		{"provider-failed", "data: {\"type\":\"response.failed\",\"response\":{\"status\":\"failed\"}}\n\n", "provider_error"},
	} {
		t.Run(test.name, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				modelFrames(w, localExcerpt, false)
				fmt.Fprint(w, test.terminalFrame)
			}))
			defer gateway.Close()
			runtime := NewExplorationRuntime(a.db, 1, configuredExploration(t, a, gateway))
			in := exploreInput{ID: eventID(), Question: "信封上写着什么？", Chapter: "night-courier"}
			exploreTestResponse(t, a.request("POST", "tidepost", in), 200)
			job := explTestClaim(t, a, runtime)
			turn := explTestExecution(t, a, runtime, job)
			result, err := turn.run(runtime.executor)
			var streamErr *aiprovider.StreamError
			if result.ErrorCode != "invalid_model_stream" || !errors.As(err, &streamErr) {
				t.Fatalf("unexpected stream failure: %+v / %v", result, err)
			}
			assertExplorationModelOutcome(t, a, job.Run, job.Attempt, test.outcome)
			result.Outcome = "runtime_error"
			if err := turn.finish(a.ctx, result); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestExplorationOrchestratorPersistsScopeChangeDuringLookup(t *testing.T) {
	a := newExplorationTestAPI(t, false)
	a.exec(t, fixture.SeedOpsSyncRuns)
	a.exec(t, fixture.SeedOpsWorlds)
	a.exec(t, fixture.SeedCompletenessExamples)
	in := exploreInput{ID: eventID(), Question: "已经发布了什么？", Chapter: "cb-chapter-2", AllowSpoilers: true}
	exploreTestResponse(t, a.request("POST", "cowboy-bebop-tv", in), 200)
	executor := explorationExecutor{}
	runtime := NewExplorationRuntime(a.db, 1, exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		// run already validated the lease's frozen scope. Replace the publication before Lookup.
		a.exec(t, fixture.ReplaceExploreAcceptance)
		return executor.Execute(ctx, turn)
	}))
	job := explTestClaim(t, a, runtime)
	turn := explTestExecution(t, a, runtime, job)
	result, err := turn.run(runtime.executor)
	if !errors.Is(err, domain.ErrScopeChanged) || result.ErrorCode != "scope_changed" {
		t.Fatalf("unexpected scope change result: %+v / %v", result, err)
	}
	var tool, status, raw, code string
	var attempt int
	var finished bool
	err = a.db.QueryRow(a.ctx, fixture.ExploreRuntimeTools, job.Run).Scan(&tool, &status, &raw, &attempt, &code, &finished)
	if err != nil || tool != "get_context" || status != "failed" || code != "scope_changed" || !finished {
		t.Fatalf("lookup receipt: %q %q %q, finished=%t / %v", tool, status, code, finished, err)
	}
	result.Outcome = "runtime_error"
	if err := turn.finish(a.ctx, result); err != nil {
		t.Fatal(err)
	}
	state := a.state(t, in.ID)
	if state.status != "failed" || state.code == nil || *state.code != "scope_changed" || !state.finished || state.usedWeb {
		t.Fatalf("unexpected terminal turn: %+v", state)
	}
}

func TestExplorationOrchestratorCompanionMediaAndFutureOutcome(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	a.exec(t, fixture.SeedCompanionStills)
	const mailboxQuestion = "阿澪在红邮筒底下看见了什么？也说说邮筒的合页。"
	const voiceQuestion = "这版给她配音的是谁？"
	const timelineQuestion = "帮我理一下时间线"
	const first = "邮筒底下那封信，连邮票都没贴呢；阿澪上夜班那会儿，先去拧红邮筒的耳朵。"
	const second = "开邮筒时，发涩的合页一响，听着像里头有只鸟在叫。"
	const hook = "我看到这儿也缓了一下。"
	const voice = "这版配音是示例演员，听着特别有辨识度。"
	const followUp = "那封信为什么连邮票都没贴？"
	releaseModel := make(chan struct{})
	defer func() {
		select {
		case <-releaseModel:
		default:
			close(releaseModel)
		}
	}()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct{ Input []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Input) == 0 {
			t.Error("missing companion input", err)
			w.WriteHeader(400)
			return
		}
		payload := request.Input[len(request.Input)-1].Content
		var input struct {
			Question string
			Evidence map[string]struct{ Text string }
		}
		if err := json.Unmarshal([]byte(payload), &input); err != nil {
			t.Error(err)
			return
		}
		citation := func(detail string) string {
			for i := 1; i <= len(input.Evidence); i++ {
				key := fmt.Sprintf("c%d", i)
				if strings.Contains(input.Evidence[key].Text, detail) {
					return key
				}
			}
			t.Errorf("missing %q in model evidence: %s", detail, payload)
			return ""
		}
		if strings.Contains(payload, "湿透的童鞋") || strings.Contains(payload, "末班渡船") {
			t.Error("later chapter entered the model input")
		}
		switch input.Question {
		case mailboxQuestion:
			letter, shift, hinge := citation("没有贴邮票"), citation("第一件事"), citation("合页发涩")
			modelFrames(w, hook+first+"〔"+letter+", "+shift+"〕\n", false)
			select {
			case <-releaseModel:
			case <-r.Context().Done():
				return
			}
			modelFrames(w, second+"〔"+hinge+"〕[[followups]]："+followUp, true)
		case voiceQuestion:
			modelFrames(w, voice+"〔"+citation("示例演员")+"〕", true)
		case timelineQuestion:
			modelFrames(w, input.Evidence["c1"].Text+"〔c1〕", true)
		default:
			t.Errorf("unexpected model request: %q", input.Question)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	t.Cleanup(gateway.Close)
	executor := configuredExploration(t, a, gateway)
	executor.search = func(ctx context.Context, title, edition, query string) ([]domain.Card, error) {
		if !strings.Contains(query, "阿澪") || !strings.Contains(query, "配音") {
			t.Errorf("pronoun follow-up lost the visible character: %q", query)
		}
		return []domain.Card{{ID: "web/cast", Kind: "web", Title: "未解锁角色", Text: "阿澪（主角） · 配音：示例演员",
			Href: "https://bgm.tv/subject/2147483647/characters"}}, nil
	}
	rt := NewExplorationRuntime(a.db, 1, executor)
	in := exploreInput{ID: eventID(), Chapter: "night-courier", Question: mailboxQuestion}
	session := exploreTestResponse(t, a.request("POST", "tidepost", in), 200).SessionID
	job := explTestClaim(t, a, rt)
	run := explTestExecution(t, a, rt, job)
	done := make(chan error, 1)
	go func() {
		result, err := run.run(rt.executor)
		if err == nil {
			err = run.finish(a.ctx, result)
		}
		done <- err
	}()
	deadline := time.Now().Add(4 * time.Second)
	var kinds []string
	for {
		if err := a.db.QueryRow(a.ctx, fixture.ExploreStreamKinds, job.Run).Scan(&kinds); err != nil {
			t.Fatal(err)
		}
		if slices.Contains(kinds, "media") {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("model reached a terminal state before media: %v, events %v", err, kinds)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("media did not arrive while the model was still streaming: %v", kinds)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if slices.Contains(kinds, "done") {
		t.Fatal("media was not progressive")
	}
	path := "tidepost?session=" + session
	running := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200).Turns[0]
	if running.Media == nil || len(*running.Media) < 2 || slices.ContainsFunc(*running.Media, func(item ExplorationMedia) bool {
		return item.AfterParagraph != 1
	}) {
		t.Fatalf("paragraph one media: %+v", running.Media)
	}
	close(releaseModel)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	query := "?session=" + session
	eventPath := "tidepost/turns/" + in.ID + "/events" + query
	events := a.request("GET", eventPath, exploreInput{})
	wire := events.Body.String()
	mediaAt, doneAt := strings.Index(wire, "event: media"), strings.Index(wire, "event: done")
	if events.Code != 200 || mediaAt < 0 || doneAt <= mediaAt || strings.Contains(wire, "[[FOLLOWUPS]]") {
		t.Fatalf("SSE order: code=%d, events=%s", events.Code, wire)
	}
	local := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200).Turns[0]
	if local.Answer != hook+first+"\n\n"+second || len(local.Artifact) != 0 ||
		local.Media == nil || len(*local.Media) == 0 || local.Bindings == nil || len(*local.Bindings) != 2 ||
		local.FollowUps == nil || len(*local.FollowUps) == 0 || (*local.FollowUps)[0] != followUp {
		t.Fatalf("local turn %+v", local)
	}

	for _, early := range *running.Media {
		if !slices.ContainsFunc(*local.Media, func(item ExplorationMedia) bool {
			return early.ID == item.ID && early.AfterParagraph == item.AfterParagraph
		}) {
			t.Fatalf("media moved after completion: %+v / %+v", early, *local.Media)
		}
	}

	for _, tc := range []struct{ question, outcome string }{
		{"湿透的童鞋是什么？", "spoiler_blocked"},
		{voiceQuestion, "web_fallback"},
	} {
		in := exploreInput{ID: eventID(), Chapter: "night-courier", Question: tc.question}
		exploreTestResponse(t, a.request("POST", path, in), 200)
		completeExploration(t, a, rt)
		history := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200).Turns
		turn := history[len(history)-1]
		if turn.Outcome == nil || *turn.Outcome != tc.outcome || len(turn.Artifact) != 0 {
			t.Fatalf("turn=%+v", turn)
		}
		if tc.outcome == "spoiler_blocked" {
			frames := a.request("GET", "tidepost/turns/"+in.ID+"/events"+query, exploreInput{}).Body.String()
			if strings.Contains(frames, "末班渡船") || strings.Contains(frames, "码头尽头") || strings.Contains(frames, "phase3-ferry") {
				t.Fatalf("future payload reached SSE: %s", frames)
			}
		} else if turn.Answer != voice || turn.Media == nil || len(*turn.Media) != 1 || (*turn.Media)[0].Kind != "character_card" ||
			(*turn.Media)[0].Person.Portrait != "/art/mio.webp" || (*turn.Media)[0].Line != "配音：示例演员" {
			t.Fatalf("web turn did not have a local portrait: %+v", turn.Media)
		}
	}

	explicit := exploreInput{ID: eventID(), Chapter: "night-courier", Question: timelineQuestion}
	exploreTestResponse(t, a.request("POST", path, explicit), 200)
	completeExploration(t, a, rt)
	history := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200).Turns
	last := history[len(history)-1]
	var artifact exploreArtifact
	var artifactCards []domain.Card
	if last.Outcome == nil || *last.Outcome != "local_answer" ||
		json.Unmarshal(last.Artifact, &artifact) != nil || json.Unmarshal(last.Cards, &artifactCards) != nil ||
		artifact.Kind != "timeline" || !artifact.valid(artifactCards) {
		t.Fatalf("explicit request did not persist a valid timeline: %s / cards=%s", last.Artifact, last.Cards)
	}
	frames := a.request("GET", "tidepost/turns/"+explicit.ID+"/events"+query, exploreInput{}).Body.String()
	if terminal := strings.Index(frames, "event: done"); terminal < 0 || !strings.Contains(frames[terminal:], `"artifact":`) {
		t.Fatalf("timeline missing from terminal frame: %s", frames)
	}

}

func TestCompanionArtifactRequiresAnExplicitRequest(t *testing.T) {
	scope := domain.FrozenScope{Question: "那一幕怎么回事？"}
	grounded := map[string]string{"receipt": "阿澪把信放进口袋里。"}
	cards := []domain.Card{{ID: "receipt", Title: "值得注意的是，红邮筒"}}
	if artifact := companionArtifact(scope, cards, grounded); artifact != nil {
		t.Fatalf("ordinary chat produced an artifact: %+v", artifact)
	}
	for question, kind := range map[string]string{"帮我理一下时间线": "timeline", "对比一下": "answer"} {
		scope.Question = question
		artifact := companionArtifact(scope, cards, grounded)
		if artifact == nil || artifact.Kind != kind || !artifact.valid(cards) || artifact.Items[0].Label != "红邮筒" {
			t.Fatalf("artifact for %q: %+v", question, artifact)
		}
	}
}
