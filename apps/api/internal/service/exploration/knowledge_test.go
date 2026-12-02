package exploration

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"
	"github.com/jackc/pgx/v5"
)

func TestUnconfirmedWitnessAndMotive(t *testing.T) {
	question := "阿澪亲眼见到送信的人，她为什么改变主意？"
	answer := StoryGap(question, "witness_reason")
	if !strings.Contains(answer, "无法确认「阿澪亲眼见到送信的人」") || !strings.Contains(answer, "动机") {
		t.Fatal(answer)
	}
	for _, other := range []string{"她为什么改变主意？", "阿澪亲眼看到了什么？"} {
		if StoryGap(other, "witness_reason") != "" {
			t.Fatal("unexpected witness and motive explanation", other)
		}
	}
}

func TestSelectCards(t *testing.T) {
	cast := candidate{Card: Card{ID: "cast", Title: "阿西莫夫", Text: "在本场景出场"}, aliases: "asimov"}
	scene := candidate{Card: Card{ID: "scene", Title: "两人走进酒吧", Text: "阿西莫夫去见酒保"}}
	evidence := candidate{Card: Card{ID: "evidence", Title: "Asteroid Blues", Text: "药品交易"}}

	for _, tt := range []struct {
		tool, query string
		want        []string
	}{
		{"resolve_entity", "ASIMOV", []string{"cast"}},
		{"search_evidence", "交易", []string{"evidence"}},
		{"search_evidence", "未来结局", []string{}},
		{"get_context", "阿西莫夫", []string{"cast", "scene", "evidence"}},
		{"get_timeline", "酒吧", []string{"scene", "evidence", "cast"}},
	} {
		t.Run(tt.tool+"/"+tt.query, func(t *testing.T) {
			cards := selectCards([]candidate{scene, evidence, cast, cast}, tt.tool, tt.query)
			var ids []string
			for _, card := range cards {
				ids = append(ids, card.ID)
			}
			if !slices.Equal(ids, tt.want) {
				t.Fatalf("got %v, want %v", ids, tt.want)
			}
		})
	}
}

func TestPublishedKnowledgeScope(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}

	const work = "tidepost"
	version, chapter, err := ResolveVersion(ctx, db, work, "", "")
	if err != nil || version <= 0 || chapter != "night-courier" {
		t.Fatalf("default chapter=%q err=%v", chapter, err)
	}
	if _, err := LookupVersion(ctx, db, work, chapter, "", "get_context", "", version+1); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("unexpected release accepted: %v", err)
	}
	chapter, err = ResolveScope(ctx, db, work, "", "ferry-register")
	if err != nil || chapter != "last-ferry" {
		t.Fatalf("scene chapter=%q err=%v", chapter, err)
	}
	for _, scope := range [][3]string{
		{work, "night-courier", "ferry-register"},
		{work, "unpublished", ""},
		{"cowboy-bebop-tv", "", "unstamped-letter"},
	} {
		if _, err := ResolveScope(ctx, db, scope[0], scope[1], scope[2]); !errors.Is(err, pgx.ErrNoRows) {
			t.Fatalf("resolved out-of-scope %v, err=%v", scope, err)
		}
	}

	cards, err := LookupVersion(ctx, db, work, "night-courier", "unstamped-letter", "get_context", "", version)
	if err != nil {
		t.Fatal(err)
	}
	if len(cards) != 3 {
		t.Fatalf("want character, scene, and one evidence card, got %+v", cards)
	}
	for _, card := range cards {
		if card.Source == "" || !strings.HasPrefix(card.ID, "tidepost/") || strings.Contains(card.Text, "末班船") {
			t.Fatalf("invalid scoped card %+v", card)
		}
	}
	cards, err = Lookup(ctx, db, work, "last-ferry", "ferry-register", "get_relations", "")
	if err != nil || len(cards) != 1 || cards[0].Text != "同场出现 · 旧渡口核对名册" {
		t.Fatalf("relations=%+v err=%v", cards, err)
	}
	cards, err = LookupAt(ctx, db, work, "night-courier", "", "get_context", "", version, "reading-inscription")
	if err != nil || len(cards) != 2 {
		t.Fatalf("paragraph scope=%+v err=%v", cards, err)
	}
	for _, card := range cards {
		if card.Kind != "evidence" || strings.HasSuffix(card.ID, "/departure") {
			t.Fatalf("later or unbounded fact in paragraph scope: %+v", card)
		}
	}
	people, err := LookupAt(ctx, db, work, "night-courier", "", "resolve_entity", "阿澪", version, "reading-inscription")
	if err != nil || len(people) != 1 || !strings.Contains(people[0].Text, "夜班邮差") {
		t.Fatalf("reader cannot identify a character named in the cited passage: %+v, %v", people, err)
	}
	people, err = LookupAt(ctx, db, work, "last-ferry", "", "resolve_entity", "渡船船长", version, "reading-waiting")
	if err != nil || len(people) != 0 {
		t.Fatalf("character outside the read paragraphs: %+v, %v", people, err)
	}
	cards, err = LookupAt(ctx, db, work, "night-courier", "", "get_context", "", version, "unresolved")
	if err != nil || len(cards) != 0 {
		t.Fatalf("unresolved paragraph scope=%+v err=%v", cards, err)
	}
	cards, err = LookupAt(ctx, db, work, "night-courier", "", "resolve_entity", "作品版本", version, "unresolved")
	if err != nil || len(cards) != 1 || cards[0].Href != "/work/tidepost" || cards[0].Source == "" || cards[0].Text != "原创短篇集 · 白帆港" {
		t.Fatalf("edition context=%+v err=%v", cards, err)
	}
	cards, err = Lookup(ctx, db, work, "night-courier", "", "search_evidence", "末班船")
	if err != nil || len(cards) != 1 || !strings.HasSuffix(cards[0].ID, "/departure") || !strings.HasSuffix(cards[0].Href, "#reading-departure") {
		t.Fatalf("evidence=%+v err=%v", cards, err)
	}
}
