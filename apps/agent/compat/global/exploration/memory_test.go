package exploration

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"folio.local/apps/agent/companion"
)

type memoryModel struct{ instructions, payload string }

func (m *memoryModel) Stream(_ context.Context, instructions, payload string, emit func(string) error) error {
	m.instructions, m.payload = instructions, payload
	return emit("那封信还没拆。〔c1〕")
}

type memoryTools struct {
	TurnTools // A call to web search for an old question would fail this test.
	final     CompanionUpdate
}

func (*memoryTools) EmitPreview(string, int)                               {}
func (m *memoryTools) Publish(_ string, _ []Card, u CompanionUpdate) error { m.final = u; return nil }

func TestExecuteSeparatesOldQuestionsFromEvidenceAndConsent(t *testing.T) {
	position := Position{Kind: "chapter", Chapter: "one"}
	member := companion.Member{Chapter: "one"}
	packs := []companion.EpisodePack{{Member: member, EpisodeData: companion.Episode{Body: companion.EpisodeBody{
		Clues: []companion.Clue{{Detail: "蓝色火漆", CoreMysteryNote: "写信人是船长", SourceRefs: []string{"sealed"}}},
	}}}}
	history := []HistoryEntry{
		{"那封信上的蓝色火漆，配音时提过吗？", "旧回答〔c9〕"},
		{"可以剧透那封信吗？", "越界回复"},
		{"写信人是船长，那封信呢？", "越界问题"},
		{"那封信和结局有关吗？", "写信人是船长"},
		{"风大吗", "门开着。"}, {"脚步呢", "在楼下。"}, {"她在吗", "还在。"}, {"他呢", "刚进屋。"},
	}
	before := slices.Clone(history)
	q := "那封信去哪了？"
	v := NewVisibility([]companion.Member{member}, packs, nil, position, q, history, true)
	material := Context{History: history, Visibility: v, Position: position, AskedQuestions: []string{"去年的隐私问题"},
		Sources: []Reference{{Citation: "c1", Card: Card{ID: "current", Text: "信封没有拆。"}}}}
	model := &memoryModel{}
	tools := &memoryTools{}
	if _, err := (Orchestrator{Model: model}).Execute(context.Background(), q, false, material, tools); err != nil {
		t.Fatal(err)
	}
	var prompt struct {
		Earlier []string       `json:"earlier_reader_questions"`
		History []HistoryEntry `json:"history"`
	}
	if err := json.Unmarshal([]byte(model.payload), &prompt); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(prompt.Earlier, []string{history[0].Question}) || !slices.Equal(prompt.History, history[4:]) ||
		!strings.Contains(model.instructions, "earlier_reader_questions") || !slices.Equal(history, before) {
		t.Fatalf("projection or source changed: %s", model.payload)
	}
	for _, bad := range []string{"旧回答", "c9", "可以剧透", "越界", "写信人是船长", "和结局有关", "隐私问题"} {
		if strings.Contains(model.payload, bad) {
			t.Errorf("sent %q to model", bad)
		}
	}
	if !tools.final.Final || len(tools.final.Bindings) != 1 || !slices.Equal(tools.final.Bindings[0].CardIDs, []string{"current"}) ||
		v.Source("sealed", companion.Source{}) || strings.Contains(RetrievalQuestion("她呢？", history), "蓝色火漆") {
		t.Fatal("an older question changed evidence, permission, or passage lookup")
	}
}

func TestHistoryCharacterBudgetAndNoHitFallback(t *testing.T) {
	history := []HistoryEntry{{"船票" + strings.Repeat("海", 158), "旧"}, {"船票" + strings.Repeat("河", 158), "旧"}}
	for range 4 {
		history = append(history, HistoryEntry{strings.Repeat("风", 300), strings.Repeat("雨", 500)})
	}
	recent, older := conversationForModel("船票放哪儿了？", history, Visibility{})
	total := utf8.RuneCountInString(strings.Join(older, ""))
	for _, h := range recent {
		total += utf8.RuneCountInString(h.Question + h.Answer)
	}
	if len(recent) != 4 || len(older) != 2 || total > 2560 || utf8.RuneCountInString(recent[3].Answer) != 420 {
		t.Fatalf("history size %d, older %d", total, len(older))
	}
	recent, older = conversationForModel("灯笼呢？", history, Visibility{})
	if len(older) != 0 || len(recent) != 4 || utf8.RuneCountInString(recent[3].Answer) != 420 {
		t.Fatal("unexpected recall for unrelated question")
	}
}
