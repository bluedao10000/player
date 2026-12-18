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

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
)

func TestOpsEpisodeExploration(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	const question = "第11集里莉莉准备了什么作战计划？请区分本集明确交代的事实和推测，不确定就说不知道，也不要剧透后续。"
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
