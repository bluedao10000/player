package exploration

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

type snapshotRecorder struct {
	TurnTools
	answers  []string
	cards    []Card
	bindings []EvidenceBinding
}

func (r *snapshotRecorder) Publish(answer string, cards []Card, bindings []EvidenceBinding) error {
	r.answers = append(r.answers, answer)
	r.cards, r.bindings = slices.Clone(cards), slices.Clone(bindings)
	return nil
}

func TestOrchestratorPublishesOnlyGroundedAppendOnlyCheckpoints(t *testing.T) {
	first := excerpt{Text: "信封上写着“交给明早还记得海的人”。", card: Card{ID: "envelope"}}
	second := excerpt{Text: "阿澪把信收到口袋里。", card: Card{ID: "pocket"}}
	tools := &snapshotRecorder{}
	a := answerSnapshot{
		ctx: context.Background(), tools: tools,
		evidence: map[string]excerpt{"c1": first, "c2": second}, excerpts: []excerpt{first, second},
	}
	for _, delta := range []string{
		"```json\n",
		"{\"text\":\"信封上写着“交给明早", "还记得海的人”。\",\"cardIds\":[\"c1\"]}\n",
		"{\"text\":\"阿澪偷了信。\",\"cardIds\":[\"c1\"]}\n",
		"```\n",
		second.Text + "〔c99〕\n",
		"[[FOLLOWUPS]]\n未来事实 https://example.test/\n",
	} {
		if err := a.add(delta); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(tools.answers, []string{first.Text}) {
		t.Fatalf("unexpected checkpoint writes: %v", tools.answers)
	}
	if err := a.publish(); err != nil {
		t.Fatal(err)
	}
	want := first.Text + "\n\n" + second.Text
	if !slices.Equal(tools.answers, []string{first.Text, want}) || len(tools.cards) != 2 ||
		len(tools.bindings) != 2 || tools.bindings[1].Paragraph != 2 || tools.bindings[1].CardIDs[0] != second.card.ID {
		t.Fatalf("unexpected projection: answers=%v cards=%+v bindings=%+v", tools.answers, tools.cards, tools.bindings)
	}
	a.lastWrite = time.Time{}
	if err := a.publish(); err != nil || len(tools.answers) != 2 {
		t.Fatalf("final checkpoint repeated without new text, answers=%v error=%v", tools.answers, err)
	}
}

func TestOrchestratorRejectsBroadEvidenceAndTrimsProtectedWebResults(t *testing.T) {
	future := newLookupPolicy("最后一集阿澪去哪了？", false)
	if len(future.excerpts([]Card{{Text: "阿澪去了旧渡口。"}})) != 0 {
		t.Fatal("a scoped passage was used for an explicitly wider question")
	}
	cause := newLookupPolicy("为什么阿澪带走了信？", false)
	if cause.tool != "get_event_causes" {
		t.Fatalf("causal question selected %s", cause.tool)
	}
	voice := newLookupPolicy("阿澪的配音是谁？我的邮箱是 test@example.invalid", false)
	if !voice.public || voice.searchQuery() != "阿澪的配音是谁" {
		t.Fatalf("public query = %q", voice.searchQuery())
	}
	cast := Card{ID: "cast", Kind: "web", Title: "未解锁角色", Text: "阿澪（主角） · 配音：示例演员；未来人物（配角） · 配音：另一人",
		Href: "https://bgm.tv/subject/2147483647/characters", Image: "https://example.test/future.webp"}
	if got := voice.webCards([]Card{cast}, nil); len(got) != 0 {
		t.Fatalf("an unverified character entered the receipt: %+v", got)
	}
	cards := voice.webCards([]Card{cast}, []Card{{Kind: "character", Title: "阿澪"}})
	if len(cards) != 1 || cards[0].Text != "阿澪 · 配音：示例演员" || cards[0].Image != "" || strings.Contains(cards[0].Title, "未解锁") {
		t.Fatalf("unsafe web projection: %+v", cards)
	}
}

func (*snapshotRecorder) Stage(string) error      { return nil }
func (*snapshotRecorder) EmitPreview(string, int) {}

type orchestratorTools struct {
	snapshotRecorder
	lookups      map[string][]Card
	webCards     []Card
	begun        []string
	lookedUp     []string
	ended        []string
	searchCalls  int
	lookupErr    error
	searchErr    error
	beginWebErr  error
	endWebErr    error
	cancelSearch context.CancelFunc
}

func (t *orchestratorTools) BeginTool(tool, _ string) (ToolReceipt, error) {
	t.begun = append(t.begun, tool)
	if tool == "search_web" && t.beginWebErr != nil {
		return ToolReceipt{}, t.beginWebErr
	}
	return ToolReceipt{ID: int64(len(t.begun)), Dispatch: true}, nil
}

func (t *orchestratorTools) EndTool(id int64, _ []Card, code, _ string, _ *int) error {
	tool := t.begun[id-1]
	t.ended = append(t.ended, tool+":"+code)
	if tool == "search_web" {
		return t.endWebErr
	}
	return nil
}

func (t *orchestratorTools) Lookup(_ context.Context, tool, _ string) ([]Card, error) {
	t.lookedUp = append(t.lookedUp, tool)
	return t.lookups[tool], t.lookupErr
}

func (t *orchestratorTools) History(context.Context) ([]HistoryEntry, error) { return nil, nil }

func (t *orchestratorTools) Search(context.Context, string) ([]Card, error) {
	t.searchCalls++
	if t.cancelSearch != nil {
		t.cancelSearch()
	}
	return t.webCards, t.searchErr
}

func TestOrchestratorSkipsWebWhenScopeOrCatalogFieldsExcludeIt(t *testing.T) {
	for _, test := range []struct {
		question, tool string
		spoilers       bool
		public         bool
		withheld       bool
	}{
		{"下一集的导演是谁？", "get_context", false, true, true},
		{"从阿澪的视角，信封里有什么？", "get_character_state", true, false, false},
		{"有哪些最新消息？", "get_context", false, true, false},
	} {
		t.Run(test.question, func(t *testing.T) {
			policy := newLookupPolicy(test.question, test.spoilers)
			if policy.public != test.public || policy.withheld != test.withheld {
				t.Fatalf("unexpected policy: %+v", policy)
			}
			tools := &orchestratorTools{}
			result, err := (Orchestrator{}).Execute(context.Background(), test.question, test.spoilers, "fixture", tools)
			if err != nil || result.AnswerStatus != "gap" || tools.searchCalls != 0 ||
				!slices.Equal(tools.begun, []string{test.tool}) || !slices.Equal(tools.lookedUp, tools.begun) ||
				!slices.Equal(tools.ended, []string{test.tool + ":"}) {
				t.Fatalf("result=%+v err=%v begun=%v looked up=%v ended=%v searches=%d", result, err, tools.begun, tools.lookedUp, tools.ended, tools.searchCalls)
			}
		})
	}
}

func TestOrchestratorAcceptsRelevantNonCatalogWebEvidenceWithSpoilers(t *testing.T) {
	const question = "有哪些最新消息？"
	card := Card{ID: "web/news", Kind: "web", Text: "最新消息显示续作已公布。", Href: "https://example.test/news"}
	policy := newLookupPolicy(question, true)
	if cards := policy.webCards([]Card{card}, nil); !policy.public || len(cards) != 1 || cards[0].ID != card.ID || cards[0].Text != card.Text {
		t.Fatalf("public question dropped relevant news: %+v", cards)
	}
	tools := &orchestratorTools{webCards: []Card{card}}
	result, err := (Orchestrator{}).Execute(context.Background(), question, true, "fixture", tools)
	// A missing model proves the evidence reached synthesis without a live provider.
	if err == nil || result.ErrorCode != "executor_unavailable" || tools.searchCalls != 1 ||
		!slices.Equal(tools.ended, []string{"get_context:", "search_web:"}) {
		t.Fatalf("result=%+v err=%v searches=%d ended=%v", result, err, tools.searchCalls, tools.ended)
	}
}

func TestOrchestratorFallsBackToLocalContextBeforeWeb(t *testing.T) {
	tools := &orchestratorTools{lookups: map[string][]Card{
		"get_context": {{ID: "local", Text: "信封上写着阿澪的名字。"}},
	}}
	result, err := (Orchestrator{}).Execute(context.Background(), "为什么阿澪拿走信封？", true, "fixture", tools)
	if err == nil || result.ErrorCode != "executor_unavailable" || tools.searchCalls != 0 ||
		!slices.Equal(tools.begun, []string{"get_event_causes", "get_context"}) || !slices.Equal(tools.lookedUp, tools.begun) ||
		!slices.Equal(tools.ended, []string{"get_event_causes:", "get_context:"}) {
		t.Fatalf("result=%+v err=%v begun=%v looked up=%v ended=%v searches=%d", result, err, tools.begun, tools.lookedUp, tools.ended, tools.searchCalls)
	}
}

func TestOrchestratorClassifiesToolFailures(t *testing.T) {
	failed := errors.New("fixture failure")
	for _, test := range []struct {
		name, wantCode, wantReceipt string
		tools                       orchestratorTools
		cancelSearch                bool
	}{
		{name: "lookup", wantReceipt: "get_context:execution_failed", tools: orchestratorTools{lookupErr: failed}},
		{name: "lookup scope", wantCode: "scope_changed", wantReceipt: "get_context:scope_changed", tools: orchestratorTools{lookupErr: ErrScopeChanged}},
		{name: "begin search receipt", wantReceipt: "get_context:", tools: orchestratorTools{beginWebErr: failed}},
		{name: "end search receipt", wantReceipt: "search_web:", tools: orchestratorTools{endWebErr: failed}},
		{name: "search", wantCode: "search_unavailable", wantReceipt: "search_web:search_unavailable", tools: orchestratorTools{searchErr: failed}},
		{name: "search and end receipt", wantReceipt: "search_web:search_unavailable", tools: orchestratorTools{searchErr: failed, endWebErr: failed}},
		{name: "search scope", wantCode: "scope_changed", wantReceipt: "search_web:scope_changed", tools: orchestratorTools{searchErr: ErrScopeChanged}},
		{name: "search cancellation", wantReceipt: "search_web:execution_failed", tools: orchestratorTools{searchErr: context.Canceled}, cancelSearch: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if test.cancelSearch {
				test.tools.cancelSearch = cancel
			}
			result, err := (Orchestrator{}).Execute(ctx, "导演是谁？", false, "fixture", &test.tools)
			ended := test.tools.ended
			if err == nil || result.ErrorCode != test.wantCode || len(ended) == 0 || ended[len(ended)-1] != test.wantReceipt {
				t.Fatalf("result=%+v err=%v ended=%v", result, err, ended)
			}
		})
	}
}

func TestAnswerSnapshotDeduplicatesOnlyExactExcerpts(t *testing.T) {
	first := excerpt{Text: "信封上写着‘交给明早还记得海的人’。", card: Card{ID: "long"}}
	second := excerpt{Text: "明早还记得海的人", card: Card{ID: "short"}}
	tools := &snapshotRecorder{}
	a := answerSnapshot{ctx: context.Background(), tools: tools}
	for _, item := range []excerpt{first, second, first, second} {
		if err := a.append(item); err != nil {
			t.Fatal(err)
		}
	}
	if a.answer != first.Text+"\n\n"+second.Text || len(a.bindings) != 2 {
		t.Fatalf("unexpected answer %q and bindings %+v", a.answer, a.bindings)
	}
}

func TestAnswerSnapshotReportsUnsafeOutputWithoutGroundedText(t *testing.T) {
	item := excerpt{Text: "信封上写着阿澪的名字。", card: Card{ID: "local"}}
	for _, text := range []string{"<script>fixture</script>\n", `{"text":"\u003cscript\u003efixture\u003c/script\u003e"}`, "system prompt"} {
		t.Run(text, func(t *testing.T) {
			tools := &snapshotRecorder{}
			a := answerSnapshot{ctx: context.Background(), tools: tools, excerpts: []excerpt{item}}
			if err := a.add(text); err != nil {
				t.Fatal(err)
			}
			result, err := a.finish("local_answer")
			if err == nil || result.ErrorCode != "unsafe_output" || len(tools.answers) != 0 {
				t.Fatalf("result=%+v err=%v published=%v", result, err, tools.answers)
			}
		})
	}
}
