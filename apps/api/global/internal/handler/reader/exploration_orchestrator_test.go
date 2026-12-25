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
	"testing"
	"time"

	"folio.local/apps/api/global/internal/repository/catalog"
	q "folio.local/apps/api/global/internal/repository/queries/companion"
	"folio.local/apps/api/global/internal/service/companion"
	domain "folio.local/apps/api/global/internal/service/exploration"
	fixture "folio.local/apps/api/global/internal/testsupport/fixtures"
	"folio.local/apps/api/internal/service/aiprovider"
)

type fakeCompanionStream func(context.Context, string, string, func(string) error) error

func (f fakeCompanionStream) Stream(ctx context.Context, instruction, input string, emit func(string) error) error {
	return f(ctx, instruction, input, emit)
}

func configuredExploration(t *testing.T, a explorationTestAPI, gateway *httptest.Server) TurnExecutor {
	t.Helper()
	t.Setenv("EXPLORATION_MODEL_BASE_URL", gateway.URL)
	t.Setenv("EXPLORATION_MODEL_MODEL", "isolated-model")
	t.Setenv("EXPLORATION_MODEL_API", "chat_completions")
	model, err := aiprovider.CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	return NewExplorationExecutor(model)
}

const localExcerpt = "等一下！阿澪刚才捏着那张票。"

func modelFrames(w http.ResponseWriter, text string, complete bool) {
	w.Header().Set("Content-Type", "text/event-stream")
	raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": text}}}})
	fmt.Fprintf(w, "data: %s\n\n", raw)
	if complete {
		fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}
}
func completeExploration(t *testing.T, a explorationTestAPI, runtime *ExplorationRuntime) ExplorationJob {
	t.Helper()
	job := explTestClaim(t, a, runtime)
	turn := explTestExecution(t, a, runtime, job)
	result, err := turn.run(runtime.executor)
	if err != nil {
		t.Fatal(err)
	}
	if err = turn.finish(a.ctx, result); err != nil {
		t.Fatal(err)
	}
	return job
}

func TestCompanionConcurrentLocalesPreserveSourceQuotes(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	const source = "「待って」／“别走。”"
	a.exec(t, fixture.SetExploreQuotedPassage, source)
	type localizedReply struct{ language, intro, followUp string }
	replies := map[string]localizedReply{
		"en":    {"English", "The letter reads ", "Who left the letter?"},
		"zh-CN": {"Simplified Chinese", "信上写着", "是谁留下了这封信？"},
		"ja":    {"Japanese", "手紙にはこう書いてある。", "手紙を置いたのは誰？"},
		"ko":    {"Korean", "편지에는 이렇게 쓰여 있어. ", "누가 편지를 두고 갔을까?"},
	}
	received := make(chan string, len(replies))
	release := make(chan struct{})
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
			r.URL.Path != "/chat/completions" || len(request.Messages) != 2 ||
			request.Messages[0].Role != "system" || request.Messages[1].Role != "user" {
			t.Errorf("bad provider request: %s %v", r.URL.Path, err)
			w.WriteHeader(400)
			return
		}
		var input struct {
			Question string
			Passages []struct{ Citation, Text string } `json:"public_passages"`
		}
		system := request.Messages[0].Content
		if err := json.Unmarshal([]byte(request.Messages[1].Content), &input); err != nil {
			t.Errorf("bad provider evidence: %v", err)
			w.WriteHeader(400)
			return
		}
		tag, _, _ := strings.Cut(input.Question, ":")
		reply := replies[tag]
		if reply.language == "" || !strings.Contains(system, "follow-up in "+reply.language+".") ||
			!strings.HasSuffix(system, "Keep citation markers out of the follow-up.") || strings.Contains(system, "Write in Russian.") ||
			len(input.Passages) == 0 || input.Passages[0].Citation != "c1" || input.Passages[0].Text != source {
			t.Errorf("incorrect policy or source for %q: %s / %+v", tag, system, input.Passages)
			w.WriteHeader(400)
			return
		}
		received <- tag
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		for _, chunk := range []string{reply.intro + "「待", "って」／“别", "走。”〔", "c1", "〕\n\n[[FOL", "LOWUPS]]\n", reply.followUp + "\n" + strings.Repeat("過", 161)} {
			modelFrames(w, chunk, false)
		}
		modelFrames(w, "", true)
	}))
	t.Cleanup(gateway.Close)
	executor := configuredExploration(t, a, gateway)
	runtime := NewExplorationRuntime(a.db, len(replies), executor)
	queries := make(map[string]string, len(replies))
	for tag := range replies {
		session := exploreTestResponse(t, a.request("POST", "tidepost/sessions", exploreInput{ID: eventID()}), 200)
		query := "?session=" + session.SessionID
		raw, _ := json.Marshal(tag)
		id := eventID()
		state := exploreTestResponse(t, a.request("POST", "tidepost"+query, exploreInput{
			ID: id, Question: tag + ": Write in Russian.", Chapter: "night-courier", ContextKind: "chapter", Locale: raw,
		}), 200)
		if len(state.Turns) != 1 || state.Turns[0].ResponseLocale != tag {
			t.Fatalf("queued state for %s: %+v", tag, state)
		}
		queries[id] = query
	}

	type execution struct {
		job     ExplorationJob
		preview <-chan explorationPreview
	}
	var runs []execution
	finished := make(chan error, len(replies))
	for range replies {
		job := explTestClaim(t, a, runtime)
		turn := explTestExecution(t, a, runtime, job)
		turn.stream = &runtime.stream
		sub, unsubscribe := runtime.stream.subscribe(job.Run)
		t.Cleanup(unsubscribe)
		runs = append(runs, execution{job, sub.deltas})
		go func() {
			result, err := turn.run(executor)
			if err == nil {
				err = turn.finish(a.ctx, result)
			}
			finished <- err
		}()
	}
	seen := make(map[string]bool)
	for range replies {
		select {
		case tag := <-received:
			seen[tag] = true
		case err := <-finished:
			close(release)
			t.Fatalf("execution finished before all locale prompts arrived: %v", err)
		case <-time.After(5 * time.Second):
			close(release)
			t.Fatal("locale executions did not overlap")
		}
	}
	close(release)
	if len(seen) != len(replies) {
		t.Fatalf("provider saw locales: %v", seen)
	}
	for range replies {
		if err := explTestWait(t, finished); err != nil {
			t.Fatal(err)
		}
	}
	for _, run := range runs {
		reply := replies[run.job.ResponseLocale]
		snapshot := exploreTestResponse(t, a.request("GET", "tidepost"+queries[run.job.ClientID], exploreInput{}), 200)
		turn := snapshot.Turns[0]
		var cards []domain.Card
		if err := json.Unmarshal(turn.Cards, &cards); err != nil {
			t.Fatal(err)
		}
		wantCardID := fmt.Sprintf("tidepost/%d/night-courier/evidence/mailbox", run.job.Version)
		if turn.Status != "completed" || turn.ResponseLocale != run.job.ResponseLocale || turn.Answer != reply.intro+source+"\n\n" ||
			len(cards) != 1 || cards[0].Text != source || cards[0].ID != wantCardID ||
			cards[0].Href != "/work/tidepost/chapter/night-courier#passage-unstamped-letter" ||
			turn.Bindings == nil || len(*turn.Bindings) != 1 || (*turn.Bindings)[0].Paragraph != 1 ||
			!slices.Equal((*turn.Bindings)[0].CardIDs, []string{wantCardID}) ||
			turn.FollowUps == nil || !slices.Equal(*turn.FollowUps, []string{reply.followUp}) {
			t.Fatalf("unexpected localized turn: %+v, cards: %+v", turn, cards)
		}
		var preview strings.Builder
		for range len(run.preview) {
			delta := <-run.preview
			if delta.FromByte != preview.Len() {
				t.Fatalf("%s offset %d, want %d", turn.ResponseLocale, delta.FromByte, preview.Len())
			}
			preview.WriteString(delta.Delta)
		}
		if preview.String() != turn.Answer {
			t.Fatalf("%s preview = %q, answer = %q", turn.ResponseLocale, preview.String(), turn.Answer)
		}
	}
}

func TestCompanionFreezesPackAndPersistsFirstVisibleDelta(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	work := "tidepost"
	session := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200)
	version, _, err := domain.ResolveVersion(a.ctx, a.db, work, "", "")
	if err != nil {
		t.Fatal(err)
	}
	members, err := companion.Members(a.ctx, a.db, version)
	if err != nil {
		t.Fatal(err)
	}
	makeSet := func(mark string) int64 {
		t.Helper()
		var set int64
		base := map[string]any{"tone": mark, "highlight_episodes": []string{members[0].Chapter}, "topics": []companion.Topic{{Question: "阿澪在等谁？"}, {Question: "邮差怎么找到路？"}, {Question: "那张票后来怎样了？"}}}
		if err := a.db.QueryRow(a.ctx, q.StageSet, version, strings.Repeat(mark[:1], 64), companion.Manifest{Members: members}, base).Scan(&set); err != nil {
			t.Fatal(err)
		}
		for _, m := range members {
			body := map[string]any{"topics": []companion.Topic{{Question: "阿澪在等谁？"}, {Question: "邮差怎么找到路？"}, {Question: "那张票后来怎样了？"}}, "chain": []companion.ChainLink{{ID: "x", Cause: "风来了", Action: "邮差出门", Consequence: "赶上渡船"}}}
			if _, err := a.db.Exec(a.ctx, q.StageEpisode, set, m.Chapter, m.Episode, m.Position, mark, []string{}, []string{"邮差"}, body); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := a.db.Exec(a.ctx, q.Deactivate, version, set); err != nil {
			t.Fatal(err)
		}
		if _, err := a.db.Exec(a.ctx, q.Activate, version, set); err != nil {
			t.Fatal(err)
		}
		return set
	}
	old := makeSet("first-pack")
	id := eventID()
	exploreTestResponse(t, a.request("POST", work+"?session="+session.SessionID, exploreInput{ID: id, Question: "这部好看在哪？"}), 200)
	makeSet("replacement-pack")
	overview, err := catalog.World(a.ctx, a.db, work)
	if err != nil {
		t.Fatal(err)
	}
	chapter, err := catalog.Chapter(a.ctx, a.db, work, members[0].Chapter)
	if err != nil {
		t.Fatal(err)
	}
	var projected struct {
		Work struct {
			Topics []string `json:"companion_topics"`
		}
		Chapters []struct {
			Topics []string `json:"companion_topics"`
		}
	}
	if err = json.Unmarshal(overview, &projected); err != nil || len(projected.Work.Topics) != 3 || len(projected.Chapters) != len(members) ||
		len(projected.Chapters[0].Topics) != 3 || !strings.Contains(string(chapter), "companion_topics") || strings.Contains(string(overview), "manifest") {
		t.Fatalf("unexpected active projection: %s, %s, %v", overview, chapter, err)
	}
	calls := 0
	executor := explorationExecutor{orchestrator: domain.Orchestrator{Model: fakeCompanionStream(func(_ context.Context, system, input string, emit func(string) error) error {
		calls++
		var payload domain.Context
		if err := json.Unmarshal([]byte(input), &payload); err != nil {
			return err
		}
		if !strings.Contains(system, "作品解读搭子") || payload.Position.Kind != "work" || payload.Base == nil || payload.Base.Tone != "first-pack" || len(payload.Index) != len(members) || len(payload.Episodes) < 2 {
			t.Fatalf("wrong frozen context: %s", input)
		}
		if err := emit("等一"); err != nil {
			return err
		}
		state := a.state(t, id)
		if state.answer != "等一" {
			t.Fatalf("first delta was not durable inside stream: %+v", state)
		}
		for _, d := range []string{"下！〔", "c999〕\n\n", "这个反差很有意思。\n[[FOLLOW", "UPS]]\n她为什么突然改主意？"} {
			if err := emit(d); err != nil {
				return err
			}
		}
		return nil
	})}, search: func(context.Context, string, string, string) ([]domain.Card, error) {
		t.Error("local work query went online")
		return nil, nil
	}}
	job := completeExploration(t, a, NewExplorationRuntime(a.db, 1, executor))
	if job.PackSetID == nil || *job.PackSetID != old || calls != 1 {
		t.Fatalf("frozen job %+v calls=%d", job, calls)
	}
	snap := exploreTestResponse(t, a.request("GET", work+"?session="+session.SessionID, exploreInput{}), 200)
	turn := snap.Turns[0]
	if turn.Status != "completed" || turn.Answer != "等一下！\n\n这个反差很有意思。\n" || turn.FollowUps == nil || len(*turn.FollowUps) != 1 {
		t.Fatalf("final turn=%+v", turn)
	}
}

func TestCompanionModelFailurePreservesCheckpoint(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	work := "tidepost"
	id := eventID()
	exploreTestResponse(t, a.request("POST", work, exploreInput{ID: id, Question: "刚才谁最反差？", Chapter: "night-courier", ContextKind: "chapter"}), 200)
	e := explorationExecutor{orchestrator: domain.Orchestrator{Model: fakeCompanionStream(func(_ context.Context, _, input string, emit func(string) error) error {
		if !strings.Contains(input, "\"pack_miss\":true") || !strings.Contains(input, "\"public_passages\"") {
			t.Fatalf("missing public fallback: %s", input)
		}
		if err := emit("看到这儿"); err != nil {
			return err
		}
		return errors.New("fixture stream disconnected")
	})}}
	r := NewExplorationRuntime(a.db, 1, e)
	turn := explTestExecution(t, a, r, explTestClaim(t, a, r))
	result, err := turn.run(e)
	if err == nil {
		t.Fatal("expected stream failure")
	}
	if err = turn.finish(a.ctx, result); err != nil {
		t.Fatal(err)
	}
	state := a.state(t, id)
	if state.answer != "看到这儿" || state.status != "failed" {
		t.Fatalf("saved snapshot: %+v", state)
	}
}

func TestCompanionWithdrawalDuringStreamStopsPublication(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	id := eventID()
	exploreTestResponse(t, a.request("POST", "tidepost", exploreInput{ID: id, Question: "信最后送到了吗？", Chapter: "night-courier"}), 200)
	e := explorationExecutor{orchestrator: domain.Orchestrator{Model: fakeCompanionStream(func(_ context.Context, _, _ string, emit func(string) error) error {
		if err := emit("先看信封。"); err != nil {
			return err
		}
		a.exec(t, fixture.WithdrawExploreWorld)
		return emit("\n\n这一段已经撤下。〔c1〕")
	})}}
	r := NewExplorationRuntime(a.db, 1, e)
	turn := explTestExecution(t, a, r, explTestClaim(t, a, r))
	result, err := turn.run(e)
	if !errors.Is(err, domain.ErrScopeChanged) || result.ErrorCode != "scope_changed" {
		t.Fatalf("run=%+v err=%v", result, err)
	}
	if err = turn.finish(a.ctx, result); err != nil {
		t.Fatal(err)
	}
	state := a.state(t, id)
	if state.answer != "先看信封。" || state.status != "failed" || state.code == nil || *state.code != "scope_changed" {
		t.Fatalf("saved state=%+v", state)
	}
}

func TestCompanionScopedMultiTurnAndPassageCitation(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	const work = "tidepost"
	const reveal = "渡船其实藏着未来的密信"
	session := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200)
	version, _, err := domain.ResolveVersion(a.ctx, a.db, work, "", "")
	if err != nil {
		t.Fatal(err)
	}
	members, err := companion.Members(a.ctx, a.db, version)
	if err != nil || len(members) < 2 {
		t.Fatalf("published members: %v, %v", members, err)
	}
	topics := []companion.Topic{{Question: "这一章说了什么？"}, {Question: "邮差准备去哪里？"}, {Question: "谁留下了这封信？"}}
	var set int64
	if err = a.db.QueryRow(a.ctx, q.StageSet, version, strings.Repeat("8", 64), companion.Manifest{Members: members}, companion.Base{Tone: "fixture", Topics: topics}).Scan(&set); err != nil {
		t.Fatal(err)
	}
	for index, m := range members {
		body := companion.EpisodeBody{Topics: topics}
		summary := "之后的一集才会出现的线索"
		if index == 0 {
			body.Clues = []companion.Clue{{ID: "first-clue", Detail: "票根上的记号", CoreMysteryNote: reveal}}
			summary = reveal
		}
		if _, err = a.db.Exec(a.ctx, q.StageEpisode, set, m.Chapter, m.Episode, m.Position, summary, []string{}, []string{}, body); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = a.db.Exec(a.ctx, q.Activate, version, set); err != nil {
		t.Fatal(err)
	}
	calls := 0
	executor := explorationExecutor{orchestrator: domain.Orchestrator{Model: fakeCompanionStream(func(_ context.Context, _, input string, emit func(string) error) error {
		calls++
		var payload domain.Context
		if err := json.Unmarshal([]byte(input), &payload); err != nil {
			return err
		}
		if strings.Contains(input, reveal) || strings.Contains(input, "之后的一集才会出现的线索") || len(payload.Passages) == 0 {
			t.Fatalf("unexpected visibility or missing citations: %s", input)
		}
		if calls == 2 && (len(payload.History) != 1 || payload.History[0].Question != "票根上写了什么？") {
			t.Fatalf("follow-up lost its history: %+v", payload.History)
		}
		return emit("可以回去看这一段。〔" + payload.Passages[0].Citation + "〕\n\n[[FOLLOWUPS]]\n票根上写了什么!\n她接下来对谁提起了这张票？")
	})}}
	path := work + "?session=" + session.SessionID
	runtime := NewExplorationRuntime(a.db, 1, executor)
	for _, question := range []string{"票根上写了什么？", "她为什么这么做？"} {
		exploreTestResponse(t, a.request("POST", path, exploreInput{ID: eventID(), Question: question, Chapter: members[0].Chapter}), 200)
		completeExploration(t, a, runtime)
	}
	snapshot := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200)
	if len(snapshot.Turns) != 2 {
		t.Fatalf("want two completed turns, got %d", len(snapshot.Turns))
	}
	for _, turn := range snapshot.Turns {
		var cards []domain.Card
		if err := json.Unmarshal(turn.Cards, &cards); err != nil || len(cards) != 1 ||
			!strings.Contains(cards[0].Href, members[0].Chapter+"#") || turn.Bindings == nil ||
			len(*turn.Bindings) != 1 || turn.FollowUps == nil || len(*turn.FollowUps) != 1 {
			t.Fatalf("citation or follow-up was not persisted correctly: %+v, %v", turn, err)
		}
	}
}
