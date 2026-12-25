package exploration

import (
	"strings"
	"testing"

	"folio.local/apps/agent/companion"
)

func TestVisibilitySeparatesClueFromReveal(t *testing.T) {
	members := []companion.Member{{Chapter: "first"}, {Chapter: "last"}}
	position := Position{Kind: "chapter", Chapter: "first"}
	sources := map[string]companion.Source{
		"a": {Chapter: "first", Block: "reveal", Scene: "reveal-scene"},
		"b": {Chapter: "last", Block: "ending"},
	}
	core := "The ferryman stole the letter"
	body := companion.EpisodeBody{
		Clues:     []companion.Clue{{Detail: "Broken seal", Echo: "a paraphrase of the ending", CoreMysteryNote: core, SourceRefs: []string{"a"}}},
		Contrasts: []companion.Fact{{Text: "The ending of the future episode", SourceRefs: []string{"b"}}},
	}
	packs := []companion.EpisodePack{{Member: members[0], EpisodeData: companion.Episode{Body: body}}}
	scope := VisibleMembers(members, position)
	v := NewVisibility(scope, packs, sources, position, "What is the broken seal?", nil, false)
	projected, err := v.Project(body, sources)
	if err != nil {
		t.Fatal(err)
	}
	got := string(projected)
	if !strings.Contains(got, "Broken seal") || strings.Contains(got, core) || strings.Contains(got, "paraphrase") || strings.Contains(got, "future episode") {
		t.Fatalf("incorrect material: %s", got)
	}
	if v.Passage("first", "reveal", "unrelated excerpt") || v.Scene("first", "reveal-scene") || v.Passage("last", "ending", "another episode") {
		t.Fatal("held-back targets were visible")
	}
	history := []HistoryEntry{{Question: "What is this?", Answer: "Look at the broken seal."}}
	v = NewVisibility(scope, packs, sources, position, "Reveal the mystery", history, false)
	if !v.Source("a", sources["a"]) || v.Source("b", sources["b"]) {
		t.Fatal("reveal did not stay in the current mystery")
	}
	overview := Position{Kind: "work"}
	v = NewVisibility(VisibleMembers(members, overview), packs, sources, overview, "Reveal the mystery: broken seal", nil, true)
	if v.Source("a", sources["a"]) {
		t.Fatal("overview unexpectedly granted reveal")
	}
}

func TestFollowUpsFilterBeforeTakingTwo(t *testing.T) {
	var parser streamParser
	parser.follow.WriteString("  Ｗｈａｔ happened?\nWhat happened!\nWhat did she see?\nWho was there?\nWhat came next?")
	got := parser.followUps([]string{"What happened?"}, func(question string) bool { return question != "Who was there?" })
	if strings.Join(got, "|") != "What did she see?|What came next?" {
		t.Fatal(got)
	}
}
