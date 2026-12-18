package exploration

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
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

func TestExecuteSeparatesOldQuestionsFromEvidence(t *testing.T) {
	position := Position{Kind: "chapter", Chapter: "one"}
	history := []HistoryEntry{
		{"那封信上的蓝色火漆，配音时提过吗？", "旧回答〔c9〕"},
		{"风大吗", "门开着。"}, {"脚步呢", "在楼下。"}, {"她在吗", "还在。"}, {"他呢", "写信人是船长。"},
	}
	before := slices.Clone(history)
	q := "那封信去哪了？"
	material := Context{History: history, Position: position, AskedQuestions: []string{"去年的隐私问题"},
		Sources: []Reference{{Citation: "c1", Card: Card{ID: "current", Text: "信封没有拆。"}}}}
	model := &memoryModel{}
	tools := &memoryTools{}
	if _, err := (Orchestrator{Model: model}).Execute(context.Background(), q, material, tools); err != nil {
		t.Fatal(err)
	}
	var prompt struct {
		Earlier []string       `json:"earlier_reader_questions"`
		History []HistoryEntry `json:"history"`
	}
	if err := json.Unmarshal([]byte(model.payload), &prompt); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(prompt.Earlier, []string{history[0].Question}) || !slices.Equal(prompt.History, history[1:]) ||
		!strings.Contains(model.instructions, "earlier_reader_questions") || !slices.Equal(history, before) {
		t.Fatalf("projection or source changed: %s", model.payload)
	}
	for _, term := range []string{"剧透", "spoiler", "beyond the reader's position"} {
		if strings.Contains(strings.ToLower(model.instructions+model.payload), term) {
			t.Errorf("unexpected progress rule %q", term)
		}
	}
	for _, bad := range []string{"旧回答", "c9", "隐私问题"} {
		if strings.Contains(model.payload, bad) {
			t.Errorf("sent %q to model", bad)
		}
	}
	if !tools.final.Final || len(tools.final.Bindings) != 1 || !slices.Equal(tools.final.Bindings[0].CardIDs, []string{"current"}) ||
		strings.Contains(RetrievalQuestion("她呢？", history), "蓝色火漆") {
		t.Fatal("an older question changed evidence or passage lookup")
	}
}

func TestHistoryCharacterBudgetAndNoHitFallback(t *testing.T) {
	history := []HistoryEntry{{"船票" + strings.Repeat("海", 158), "旧"}, {"船票" + strings.Repeat("河", 158), "旧"}}
	for range 4 {
		history = append(history, HistoryEntry{strings.Repeat("风", 300), strings.Repeat("雨", 500)})
	}
	recent, older := conversationForModel("船票放哪儿了？", history)
	total := utf8.RuneCountInString(strings.Join(older, ""))
	for _, h := range recent {
		total += utf8.RuneCountInString(h.Question + h.Answer)
	}
	if len(recent) != 4 || len(older) != 2 || total > 2560 || utf8.RuneCountInString(recent[3].Answer) != 420 {
		t.Fatalf("history size %d, older %d", total, len(older))
	}
	recent, older = conversationForModel("灯笼呢？", history)
	if len(older) != 0 || len(recent) != 4 || utf8.RuneCountInString(recent[3].Answer) != 420 {
		t.Fatal("unexpected recall for unrelated question")
	}
}
