package reader

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	q "folio.local/apps/api/internal/repository/queries/reader"
	domain "folio.local/apps/api/internal/service/exploration"
)

func TestOpsEpisodeExploration(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	const question = "第11集里莉莉准备了什么作战计划？请区分本集明确交代的事实和推测，不确定就说不知道。"
	const passage = "莉莉则悄悄策划一场利用强化赋予魔术的作战，想避免村民发现雷恩的真正实力。"
	var changed atomic.Bool
	var status atomic.Int32
	status.Store(503)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/knowledge/worlds/tidepost/chapters/episode-11" {
			http.NotFound(w, r)
			return
		}
		if code := status.Load(); code != 200 {
			w.WriteHeader(int(code))
			return
		}
		text := passage
		if changed.Load() {
			text = "修订后的段落"
		}
		fmt.Fprintf(w, `{"content_kind":"editorial_guide","work":{"slug":"tidepost","title":"测试作品","edition_label":"TV"},"chapter":{"slug":"episode-11","href":"/work/tidepost/chapter/episode-11","episode":11,"title":"玛蒂娜重新走出家门","read_state":"readable"},"blocks":[{"key":"paragraph-2","text":%q}],"guide":{"choices":["虚构选择"]},"next_chapter":{"title":"后续秘密"}}`, text)
	}))
	defer server.Close()
	t.Setenv("OPS_CHAPTER_CONTENT_URL", server.URL)
	entry := exploreInput{ID: eventID(), Chapter: "episode-11", ContextKind: "chapter"}
	exploreTestResponse(t, a.request("POST", "tidepost/sessions", entry), 503)
	status.Store(200)
	opened := exploreTestResponse(t, a.request("POST", "tidepost/sessions", entry), 200)
	if opened.Chapter != entry.Chapter || opened.SessionID != entry.ID {
		t.Fatal(opened)
	}
	g := trialClient{api: a}.issue(t)
	guestEntry := entry
	guestEntry.ID = eventID()
	g.call(t, "POST", "exploration/tidepost/sessions", guestEntry, 200)
	guestLink := "exploration/tidepost?session=" + guestEntry.ID
	in := exploreInput{ID: eventID(), Chapter: entry.Chapter, ContextKind: "chapter", Question: question}
	var guest exploreTestSnapshot
	for range 2 {
		if err := json.Unmarshal(g.call(t, "POST", guestLink, in, 200), &guest); err != nil || len(guest.Turns) != 1 || guest.Chapter != entry.Chapter {
			t.Fatal(guest, err)
		}
	}
	calls := 0
	model := fakeCompanionStream(func(ctx context.Context, instruction, input string, emit func(string) error) error {
		calls++
		if !strings.Contains(instruction, "缺少步骤、原话或结果就直说不知道") {
			t.Fatal("missing evidence policy")
		}
		if !strings.Contains(input, passage) || strings.Contains(input, "后续秘密") || strings.Contains(input, "虚构选择") || !strings.Contains(input, "episode-11") {
			t.Fatal(input)
		}
		if calls == 2 && !strings.Contains(input, question) {
			t.Fatal("missing claimed history", input)
		}
		return emit("她想用强化赋予魔术，避免村民发现雷恩的真正实力。〔c1〕具体步骤不知道。")
	})
	runtime := NewExplorationRuntime(a.db, 1, explorationExecutor{orchestrator: domain.Orchestrator{Model: model}})
	first := explTestClaim(t, a, runtime)
	failed := explTestExecution(t, a, runtime, first)
	status.Store(503)
	if _, err := failed.run(runtime.executor); err == nil || calls != 0 {
		t.Fatal("used unavailable chapter")
	}
	if err := failed.finish(a.ctx, TurnResult{Outcome: "runtime_error", ErrorCode: "execution_failed"}); err != nil {
		t.Fatal(err)
	}
	status.Store(200)
	retry := in
	retry.RetryFailed = true
	g.call(t, "POST", guestLink, retry, 200)
	if next := completeExploration(t, a, runtime); next.Run != first.Run || next.Attempt != 2 {
		t.Fatal("retry lost original turn")
	}
	var claimed bool
	if err := a.db.QueryRow(a.ctx, q.ClaimGuestTrial, tokenDigest(g.token), a.reader).Scan(&claimed); err != nil || !claimed {
		t.Fatal(err)
	}
	link := "tidepost?session=" + guest.SessionID
	saved := exploreTestResponse(t, a.request("GET", link, exploreInput{}), 200)
	if len(saved.Turns) != 1 || saved.Turns[0].Status != "completed" || !strings.Contains(saved.Turns[0].Answer, "强化赋予") {
		t.Fatal(saved)
	}
	activity := a.readerRequest("GET", "activity", nil)
	if activity.Code != 200 || !strings.Contains(activity.Body.String(), guest.SessionID) || !strings.Contains(activity.Body.String(), `"episode":11`) {
		t.Fatal("missing episode in claimed activity", activity.Body.String())
	}
	in.ID = eventID()
	in.Question = "她为什么要这么做？"
	exploreTestResponse(t, a.request("POST", link, in), 200)
	completeExploration(t, a, runtime)
	in.ID = eventID()
	exploreTestResponse(t, a.request("POST", "tidepost?session="+entry.ID, in), 200)
	changed.Store(true)
	job := explTestClaim(t, a, runtime)
	turn := explTestExecution(t, a, runtime, job)
	result, err := turn.run(runtime.executor)
	if err == nil || result.ErrorCode != "scope_changed" || calls != 2 {
		t.Fatal(result, err, calls)
	}
	status.Store(404)
	entry.ID = eventID()
	exploreTestResponse(t, a.request("POST", "tidepost/sessions", entry), 404)
}

func TestOpsIntroAndEvidenceAcrossTurns(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	const intro = "被揭穿冒险者等级造假后，玛蒂娜把自己关在家里。雷恩前来找她，也让她重新面对村民对她的信任。"
	const report = "雷恩告诉她，村民信赖的是她一路以来的努力，而非头衔。"
	const preparation = "重新振作的玛蒂娜和村民们团结起来，为独眼巨人的再次来袭做准备。"
	const href = "/work/tidepost/chapter/episode-11"
	var summary atomic.Value
	summary.Store("")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"content_kind":"editorial_guide","work":{"slug":"tidepost","title":"测试作品"},"chapter":{"slug":"episode-11","href":%q,"episode":11,"title":"第 11 集","intro":%q,"read_state":"readable"},"blocks":[{"key":"paragraph-1","text":%q},{"key":"paragraph-2","text":%q}],"next_chapter":{"intro":"错误来源"}}`, href, summary.Load(), report, preparation)
	}))
	defer srv.Close()
	t.Setenv("OPS_CHAPTER_CONTENT_URL", srv.URL)
	in := exploreInput{ID: eventID(), Chapter: "episode-11", ContextKind: "chapter"}
	opened := exploreTestResponse(t, a.request("POST", "tidepost/sessions", in), 200)
	path := "tidepost?session=" + opened.SessionID
	questions := []string{"雷恩告诉玛蒂娜什么？", "依据呢？她是否一直躲家、他来访后她做了什么、结尾出门了吗？", "那他送了蓝宝石戒指吗？"}
	calls := 0
	model := fakeCompanionStream(func(_ context.Context, ins, input string, emit func(string) error) error {
		var p struct {
			Question   string
			History    []domain.HistoryEntry
			Passages   []struct{ Citation, Text string } `json:"public_passages"`
			References []struct{ Citation, Text, Title string }
		}
		if err := json.Unmarshal([]byte(input), &p); err != nil || len(p.History) != calls || p.Question != questions[calls] || len(p.Passages) != 2 || strings.Contains(input, "错误来源") {
			t.Fatal(input, err)
		}
		refs := map[string]string{}
		for _, p := range p.Passages {
			refs[p.Text] = p.Citation
		}
		if refs[report] == "" || refs[preparation] == "" {
			t.Fatal(p.Passages)
		}
		calls++
		if calls == 1 {
			if len(p.References) != 0 {
				t.Fatal("old queued job acquired a new introduction")
			}
			return emit("雷恩说村民信赖她的努力。〔" + refs[report] + "〕")
		}
		if len(p.References) != 1 || p.References[0].Text != intro || p.References[0].Citation != "c3" || !strings.Contains(p.References[0].Title, "简介") {
			t.Fatal(input)
		}
		if calls == 2 {
			for _, rule := range []string{"在正文写出具体线索", "发生过不等于一直持续", "只对缺证的细节", "多问点要逐个回应"} {
				if !strings.Contains(ins, rule) {
					t.Fatal(rule)
				}
			}
			if p.History[0].Question != questions[0] || !strings.Contains(p.History[0].Answer, "努力") {
				t.Fatal(p.History)
			}
			return emit("她把自己关在家里，雷恩去找她。没说躲了多久。〔c3〕\n\n雷恩提到了村民看重她的努力。〔" + refs[report] + "〕\n\n她后来和村民一起备战。她紧接着的动作和结尾是否出门都不清楚。〔" + refs[preparation] + "〕")
		}
		if !strings.Contains(ins, "未经证实的前提") || strings.Contains(ins, "蓝宝石") || !strings.Contains(p.History[1].Answer, "没说躲了多久") {
			t.Fatal(input)
		}
		return emit("没有依据说他送过戒指。")
	})
	runtime := NewExplorationRuntime(a.db, 1, explorationExecutor{orchestrator: domain.Orchestrator{Model: model}})
	for _, q := range questions {
		in.ID, in.Question = eventID(), q
		exploreTestResponse(t, a.request("POST", path, in), 200)
		summary.Store(intro)
		completeExploration(t, a, runtime)
	}
	saved := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200)
	if len(saved.Turns) != 3 || calls != 3 {
		t.Fatal(saved)
	}
	turn := saved.Turns[1]
	var cards []domain.Card
	if json.Unmarshal(turn.Cards, &cards) != nil || len(cards) != 3 || turn.Bindings == nil || len(*turn.Bindings) != 3 || strings.Contains(turn.Answer, "〔") {
		t.Fatal(turn)
	}
	for i, url := range []string{href, href + "#paragraph-1", href + "#paragraph-2"} {
		binding := (*turn.Bindings)[i]
		if binding.Paragraph != i+1 || len(binding.CardIDs) != 1 || binding.CardIDs[0] != cards[i].ID || cards[i].Href != url {
			t.Fatal(binding, cards)
		}
	}
	in.ID = eventID()
	exploreTestResponse(t, a.request("POST", path, in), 200)
	summary.Store("简介已被修订")
	job := explTestClaim(t, a, runtime)
	result, err := explTestExecution(t, a, runtime, job).run(runtime.executor)
	if err == nil || result.ErrorCode != "scope_changed" || calls != 3 {
		t.Fatal(result, err)
	}
}
