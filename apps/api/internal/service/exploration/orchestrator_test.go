package exploration

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

type snapshotRecorder struct {
	TurnTools
	answers  []string
	cards    []Card
	bindings []EvidenceBinding
	updates  []CompanionUpdate
	previews []string
}

func (r *snapshotRecorder) Publish(answer string, cards []Card, update CompanionUpdate) error {
	r.answers = append(r.answers, answer)
	r.cards = slices.Clone(cards)
	r.bindings = nil
	for _, b := range update.Bindings {
		r.bindings = append(r.bindings, EvidenceBinding{Paragraph: b.Paragraph, CardIDs: slices.Clone(b.CardIDs)})
	}
	r.updates = append(r.updates, update)
	return nil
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
	cards := voice.webCards([]Card{cast}, []CharacterName{{Name: "阿澪"}})
	if len(cards) != 1 || cards[0].Text != "阿澪 · 配音：示例演员" || cards[0].Image != "" || strings.Contains(cards[0].Title, "未解锁") {
		t.Fatalf("unsafe web projection: %+v", cards)
	}
}

func TestCompanionExcerptsKeepExplicitShortTopics(t *testing.T) {
	policy := newLookupPolicy("阿澪在红邮筒底下看见了什么？也说说邮筒的合页。", false)
	cards := []Card{
		{ID: "scene", Kind: "scene", Text: "阿澪上夜班的第一件事，是去拧一拧门口那只红邮筒的耳朵。"},
		{ID: "duplicate", Kind: "evidence", Text: "阿澪上夜班的第一件事，是去拧一拧门口那只红邮筒的耳朵"},
		{ID: "hinge", Kind: "evidence", Text: "盐分让合页发涩，打开时像有只鸟在里面叫。"},
		{ID: "incidental", Kind: "evidence", Text: "桌上放着一只邮筒。"},
	}
	got := policy.excerpts(cards)
	if len(got) != 2 || got[0].card.ID != "scene" || got[1].card.ID != "hinge" {
		t.Fatalf("expected the scene and hinge excerpts, got %+v", got)
	}
}

func (*snapshotRecorder) Stage(string) error                { return nil }
func (r *snapshotRecorder) EmitPreview(delta string, _ int) { r.previews = append(r.previews, delta) }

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
	guard        CompanionScope
	history      []HistoryEntry
	lastSearch   string
	future       bool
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

func (t *orchestratorTools) History(context.Context) ([]HistoryEntry, error) { return t.history, nil }
func (t *orchestratorTools) FutureEvidenceExists(context.Context, string) (bool, error) {
	return t.future, nil
}

func (t *orchestratorTools) CompanionScope(context.Context) (CompanionScope, error) {
	return t.guard, nil
}

func (t *orchestratorTools) Search(_ context.Context, query string) ([]Card, error) {
	t.searchCalls++
	t.lastSearch = query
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

func TestOrchestratorUsesVisibleNamesAndCompanionContext(t *testing.T) {
	local := Card{ID: "local", Kind: "scene", Text: "鸣人握紧了手里的苦无。"}
	for _, tc := range []struct {
		question             string
		future, wantGrounded bool
	}{
		{question: "聊聊鸣人吧", wantGrounded: true},
		{question: "这集看得我好难受", wantGrounded: true},
		{question: "太虐了受不了", wantGrounded: true},
		{question: "好喜欢这一段", wantGrounded: true},
		{question: "帮我整理一下人物关系图", wantGrounded: true},
		{question: "帮我总结这集的角色", wantGrounded: true},
		{question: "好喜欢这一段，阿陌为什么会背叛大家？"},
		{question: "这集看得我好难受", future: true},
	} {
		t.Run(tc.question, func(t *testing.T) {
			tools := &orchestratorTools{
				lookups: map[string][]Card{"get_context": {local}},
				guard:   CompanionScope{People: []CharacterName{{Slug: "naruto", Name: "漩涡鸣人"}}},
				future:  tc.future,
			}
			result, err := (Orchestrator{}).Execute(context.Background(), tc.question, false, "fixture", tools)
			// The deliberately unconfigured model is reached only with eligible evidence.
			if tc.wantGrounded && (err == nil || result.ErrorCode != "executor_unavailable") ||
				!tc.wantGrounded && (err != nil || result.AnswerStatus != "gap") || tools.searchCalls != 0 {
				t.Fatalf("result=%+v err=%v searches=%d", result, err, tools.searchCalls)
			}
		})
	}
}

func TestOrchestratorResolvesPronounsAndCastAliases(t *testing.T) {
	person := CharacterName{Slug: "naruto", Name: "漩涡鸣人", Original: "うずまきナルト"}
	card := Card{ID: "cast", Kind: "web", Text: "うずまきナルト（主角） · 配音：竹内顺子", Href: "https://bgm.tv/subject/123/characters"}
	tools := &orchestratorTools{
		guard:    CompanionScope{People: []CharacterName{person}},
		history:  []HistoryEntry{{Question: "聊聊鸣人吧", Answer: "他握紧了手里的苦无。"}},
		webCards: []Card{card},
	}
	result, err := (Orchestrator{}).Execute(context.Background(), "这版给他配音的是谁？", false, "fixture", tools)
	if err == nil || result.ErrorCode != "executor_unavailable" || !strings.Contains(tools.lastSearch, person.Name) ||
		!strings.Contains(tools.lastSearch, person.Original) {
		t.Fatalf("result=%+v err=%v search=%q", result, err, tools.lastSearch)
	}
	other := CharacterName{Name: "西直树", Slug: "west"}
	requested := CharacterName{Name: "东直树", Slug: "east"}
	policy := newLookupPolicy("东直树的配音是谁？", false)
	policy.knownPeople = []CharacterName{other, requested}
	card.Text = "直树（主角） · 配音：示例演员"
	if got := policy.webCards([]Card{card}, []CharacterName{requested}); len(got) != 0 {
		t.Fatalf("ambiguous given name authorized credit: %+v", got)
	}
	if got := resolveCharacterNames(policy.knownPeople, "直树的配音是谁？"); len(got) != 0 {
		t.Fatalf("ambiguous given name selected a character: %+v", got)
	}
	policy.knownPeople = []CharacterName{requested}
	if got := policy.webCards([]Card{card}, []CharacterName{requested}); len(got) != 1 || !strings.HasPrefix(got[0].Text, "东直树 · 配音") {
		t.Fatalf("unique given name lost credit: %+v", got)
	}
}
