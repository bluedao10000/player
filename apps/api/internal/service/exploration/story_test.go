package exploration_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/service/story"
	"anime-agent/api/internal/testsupport"
	"anime-agent/api/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

// The audience sees the claim in a later chapter. The named witness has a
// separate awareness reference. Neither time is inferred from an appearance.
func TestReaderStoryBoundaries(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	read := func(chapter string) []story.Source {
		t.Helper()
		var sources []story.Source
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			var err error
			sources, err = story.Sources(ctx, tx, "tidepost", chapter)
			return err
		})
		if err != nil || len(sources) < 3 {
			t.Fatalf("source %s: %+v, %v", chapter, sources, err)
		}
		return sources
	}
	early, later := read("night-courier"), read("last-ferry")
	a := story.Assertion{Work: "tidepost", Version: early[0].Version, Key: "mio-reader-test", Domain: "character", Subject: "mio",
		Predicate: "decision.action", Text: "阿澪收起了来信。", AssertionType: "fact", Confidence: 1,
		Evidence: []story.Ref{early[2].Ref}, Reveal: later[1].Ref, Awareness: map[string]story.Ref{"mio": later[2].Ref},
		Provenance: story.Provenance{Source: "test-reader-boundaries"}}
	id, err := story.Propose(ctx, db, a, "editor")
	if err != nil {
		t.Fatal(err)
	}
	if err = story.Verify(ctx, db, id, "reviewer", "核对编辑稿"); err != nil {
		t.Fatal(err)
	}
	if err = story.Publish(ctx, db, id, "operator"); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, chapter, anchor, tool, question, perspective string
		want                                               int
	}{
		{"before reveal", "night-courier", "", "get_character_decision", "", "", 0},
		{"before reveal paragraph", "last-ferry", "reading-waiting", "get_character_decision", "", "", 0},
		{"revealed to reader", "last-ferry", "reading-missing-ticket", "get_character_decision", "", "", 1},
		{"witness still unaware", "last-ferry", "reading-missing-ticket", "get_character_state", "阿澪知道什么？", "mio", 0},
		{"witness now aware", "last-ferry", "reading-departure", "get_character_state", "阿澪知道什么？", "mio", 1},
		{"different witness", "last-ferry", "", "get_character_state", "从船长的角度看，他亲眼看见了什么？", "mio", 0},
		{"unknown user perspective", "last-ferry", "", "get_character_state", "她亲眼看见了什么？", "mio", 0},
		{"unrequested witness", "last-ferry", "", "get_character_state", "讲个故事。", "mio", 0},
		{"legacy tool cannot reveal spectator evidence", "last-ferry", "", "get_context", "阿澪亲眼看见了什么？", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cards, err := exploration.LookupStoryAt(ctx, db, a.Work, tc.chapter, "", tc.tool, "", a.Version, tc.anchor, exploration.StoryScope{Question: tc.question, Perspective: tc.perspective})
			if err != nil || len(cards) != tc.want {
				t.Fatalf("want %d, got %+v, %v", tc.want, cards, err)
			}
			if len(cards) > 0 && (cards[0].Kind != "assertion" || len(cards[0].EvidenceIDs) != 1 || cards[0].AssertionType != "fact" || cards[0].Source == "") {
				t.Fatal(cards)
			}
		})
	}
	// The chapter used for a retrospective question comes from the reader, even if
	// the model omits storyAt or requests an arbitrarily late story-world time.
	for i, slug := range []string{"night-courier", "last-ferry"} {
		if _, err := db.Exec(ctx, fixtures.PlaceStoryChapter, a.Version, slug, []int{3, 8}[i]); err != nil {
			t.Fatal(err)
		}
	}
	late := 100
	for _, question := range []string{"阿澪在第三集时知道什么？", "上一集阿澪知道什么？", "在第八集之前阿澪知道什么？"} {
		for _, when := range []*int{nil, &late} {
			cards, err := exploration.LookupStoryAt(ctx, db, a.Work, "last-ferry", "", "get_character_state", "", a.Version, "", exploration.StoryScope{Question: question, Perspective: "mio", StoryAt: when})
			if err != nil || len(cards) != 0 {
				t.Fatalf("retrospective %q %+v %v", question, cards, err)
			}
		}
	}
	for _, tc := range []struct {
		name, question, anchor string
		wantEnding             bool
	}{
		{"implied newcomer opening", "把这一段故事讲给一个还没看过这部作品的人听。", "", false},
		{"explicit opening", "把第一集开场讲给一个新读者听。", "", false},
		{"explicit opening ignores unresolved anchor", "把第一集开场讲给一个新读者听。", "unresolved", false},
		{"specific start for a newcomer", "从没贴邮票的信开始，把这段故事讲给新读者。", "", true},
		{"specific start keeps reader anchor", "从没贴邮票的信开始，把这段故事讲给新读者。", "reading-mailbox", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cards, err := exploration.LookupStoryAt(ctx, db, a.Work, "night-courier", "", "get_context", "", a.Version, tc.anchor, exploration.StoryScope{Question: tc.question})
			if err != nil || len(cards) == 0 {
				t.Fatal("opening scope empty", err)
			}
			ending := slices.ContainsFunc(cards, func(card exploration.Card) bool { return strings.Contains(card.Text, "退件格") })
			if ending != tc.wantEnding {
				t.Fatalf("expected ending %t, got %+v", tc.wantEnding, cards)
			}
		})
	}
	worldCards, err := exploration.LookupStoryAt(ctx, db, a.Work, "night-courier", "", "get_world_knowledge", "背景", a.Version, "", exploration.StoryScope{Question: "故事的背景设定是怎样的？"})
	if err != nil || len(worldCards) != 1 || worldCards[0].Kind != "assertion" || worldCards[0].Domain != "world" || worldCards[0].Source == "" || len(worldCards[0].EvidenceIDs) == 0 {
		t.Fatalf("world setting fallback=%+v err=%v", worldCards, err)
	}
	verifyAndPublish := func(id int64) {
		t.Helper()
		if err := story.Verify(ctx, db, id, "reviewer", "逐项核对测试引用"); err != nil {
			t.Fatal(err)
		}
		if err := story.Publish(ctx, db, id, "operator"); err != nil {
			t.Fatal(err)
		}
	}
	publish := func(a story.Assertion) int64 {
		t.Helper()
		id, err := story.Propose(ctx, db, a, "editor")
		if err != nil {
			t.Fatal(err)
		}
		verifyAndPublish(id)
		return id
	}
	state := a
	state.Key = "audience-knows"
	state.Predicate = "knowledge"
	state.Text = "原文只确认阿澪认出了信上的颜色。"
	state.Awareness = nil
	publish(state)
	scope := exploration.StoryScope{Question: "阿澪当时知道那是什么颜色吗？", Perspective: "mio"}
	for _, test := range []struct {
		question string
		want     int
	}{
		{scope.Question, 1}, {"从阿澪的视角看，她当时知道那是什么颜色吗？", 0},
	} {
		scope.Question = test.question
		cards, err := exploration.LookupStoryAt(ctx, db, a.Work, "last-ferry", "", "get_character_state", "audience-knows", a.Version, "", scope)
		if err != nil || len(cards) != test.want || len(cards) > 0 && cards[0].KnowledgeScope != "reader_assessment" {
			t.Fatalf("%s %+v %v", test.question, cards, err)
		}
	}
	event := a
	event.Key = "later-event"
	event.Domain = "event"
	event.Predicate = "action"
	event.Subject = "ferry"
	event.Awareness = nil
	event.Evidence = []story.Ref{later[2].Ref}
	event.Reveal = later[2].Ref
	eventID := publish(event)
	link := a
	link.Key = "earlier-setup"
	link.Domain = "narrative"
	link.Predicate = "setup"
	link.Reveal = early[2].Ref
	link.Links = []story.Link{{Kind: "payoff", Key: event.Key, ID: eventID, Evidence: early[2].Ref}}
	var snapshot string
	if err := db.QueryRow(ctx, fixtures.StorySnapshot).Scan(&snapshot); err != nil {
		t.Fatal(err)
	}
	linkID, err := story.Propose(ctx, db, link, "editor")
	if err != nil {
		t.Fatal(err)
	}
	pending, err := exploration.LookupAt(ctx, db, a.Work, "last-ferry", "", "get_context", link.Key, a.Version, "reading-departure")
	if err != nil || slices.ContainsFunc(pending, func(card exploration.Card) bool { return card.Kind == "assertion" }) {
		t.Fatal("candidate visible to reader", pending, err)
	}
	verifyAndPublish(linkID)
	for _, chapter := range []string{"night-courier", "last-ferry"} {
		cards, err := exploration.LookupAt(ctx, db, a.Work, chapter, "", "get_narrative_links", link.Key, a.Version, "")
		if err != nil || chapter == "night-courier" && len(cards) > 0 || chapter == "last-ferry" && (len(cards) != 1 || len(cards[0].Links) != 1 || len(cards[0].EvidenceIDs) != 2) {
			t.Fatalf("%s %+v %v", chapter, cards, err)
		}
	}
	linkCardID := fmt.Sprintf("%s/%d/assertion/%d", a.Work, a.Version, linkID)
	for _, tc := range []struct {
		name, chapter, anchor, tool, query string
		scope                              exploration.StoryScope
		wantGraph                          bool
	}{
		{name: "visible context", chapter: "last-ferry", anchor: "reading-departure", tool: "get_context", query: "earlier-setup", wantGraph: true},
		{name: "lookup from visible target", chapter: "last-ferry", anchor: "reading-departure", tool: "get_context", query: "later-event？", wantGraph: true},
		{name: "named character", chapter: "last-ferry", anchor: "reading-departure", tool: "get_narrative_links", query: "阿澪？", wantGraph: true},
		{name: "target beyond reading anchor", chapter: "last-ferry", anchor: "reading-waiting", tool: "get_context", query: "earlier-setup"},
		{name: "future target chapter", chapter: "night-courier", tool: "get_context", query: "earlier-setup"},
		{name: "empty query", chapter: "last-ferry", tool: "get_context"},
		{name: "unrelated query", chapter: "last-ferry", tool: "get_context", query: "unrelated"},
		{name: "publication after turn started", chapter: "last-ferry", tool: "get_context", query: "earlier-setup", scope: exploration.StoryScope{Snapshot: snapshot}},
		{name: "named viewpoint cannot use audience context", chapter: "last-ferry", tool: "get_context", query: "earlier-setup", scope: exploration.StoryScope{Question: "阿澪亲眼看见了什么？"}},
		{name: "ambiguous viewpoint cannot use audience context", chapter: "last-ferry", tool: "get_context", query: "earlier-setup", scope: exploration.StoryScope{Question: "她亲眼看见了什么？"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cards, err := exploration.LookupStoryAt(ctx, db, a.Work, tc.chapter, "", tc.tool, tc.query, a.Version, tc.anchor, tc.scope)
			if err != nil || len(cards) > 12 {
				t.Fatalf("context %+v, %v", cards, err)
			}
			found := slices.ContainsFunc(cards, func(card exploration.Card) bool { return card.ID == linkCardID && len(card.Links) == 1 })
			if found != tc.wantGraph {
				t.Fatalf("expected graph card %t, got %+v", tc.wantGraph, cards)
			}
		})
	}
	if err := db.QueryRow(ctx, fixtures.StorySnapshot).Scan(&snapshot); err != nil {
		t.Fatal(err)
	}
	event.Text = "末班渡船后来开了。"
	event.Supersedes = eventID
	publish(event)
	for _, saved := range []string{"", snapshot} {
		cards, err := exploration.LookupStoryAt(ctx, db, a.Work, "last-ferry", "", "get_context", link.Key, a.Version, "reading-departure", exploration.StoryScope{Snapshot: saved})
		found := slices.ContainsFunc(cards, func(card exploration.Card) bool { return card.ID == linkCardID })
		if err != nil || found != (saved != "") {
			t.Fatal("graph endpoint did not match its pinned revision", cards, err)
		}
	}
	if _, err = exploration.LookupStoryAt(ctx, db, a.Work, "last-ferry", "", "get_story_events", "", a.Version+123, "", exploration.StoryScope{}); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("edition not rejected", err)
	}
}
