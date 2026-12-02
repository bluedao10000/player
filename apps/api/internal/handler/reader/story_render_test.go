package reader

import (
	"context"
	"testing"

	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"
)

func TestRenditionCannotAssignPronounToUncitedPartner(t *testing.T) {
	card := domain.Card{ID: "vial", Kind: "assertion", AssertionType: "fact", Text: "两人离开时，斯派克已经拿到一瓶药。"}
	statement := "斯派克与杰特离开时，斯派克已经拿到药。"
	a := &exploreArtifact{Items: []exploreArtifactItem{{Label: "作品事实", Text: statement, CardIDs: []string{card.ID}}}}
	answer := correctStoryCast([]string{"斯派克", "杰特"}, map[string]domain.Card{card.ID: card}, "斯派克怎么拿到药？", statement, a)
	if answer != card.Text || a.Items[0].Text != card.Text {
		t.Fatalf("unguarded rendition %q %+v", answer, a)
	}
}

func TestMixedStoryRenditionChecksEachAssertionAgainstItsCitations(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	version, _, err := domain.ResolveVersion(ctx, db, "tidepost", "", "")
	if err != nil {
		t.Fatal(err)
	}

	assertion := domain.Card{ID: "watch", Kind: "assertion", AssertionType: "fact", Text: "阿澪手里的怀表走出一格。"}
	passage := domain.Card{ID: "pier", Kind: "evidence", Text: "渡船船长靠在缆桩旁。"}
	wrong := "守塔人看见阿澪手里的怀表走出一格。"
	supported := "渡船船长靠在缆桩旁，阿澪手里的怀表走出一格。"
	a := &exploreArtifact{Items: []exploreArtifactItem{
		{Label: "作品事实", Text: passage.Text, CardIDs: []string{passage.ID}},
		{Label: "作品事实", Text: wrong, CardIDs: []string{passage.ID, assertion.ID}},
		{Label: "作品事实", Text: supported, CardIDs: []string{passage.ID, assertion.ID}},
	}}
	answer, err := (service{db: db}).checkStoryCast(ctx, version, "阿澪的怀表后来怎样？",
		passage.Text+"\n\n"+wrong+"\n\n"+supported, a, []domain.Card{passage, assertion})
	if err != nil {
		t.Fatal(err)
	}
	want := passage.Text + "\n\n" + assertion.Text + "\n\n" + supported
	if answer != want || a.Items[0].Text != passage.Text || a.Items[1].Text != assertion.Text ||
		len(a.Items[1].CardIDs) != 1 || a.Items[1].CardIDs[0] != assertion.ID || a.Items[2].Text != supported {
		t.Fatalf("incorrect rendition %q, items %+v", answer, a.Items)
	}
}

func TestReviewedStoryPersistsOnlyWholeApprovedAnswer(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	version, _, err := domain.ResolveVersion(ctx, db, "tidepost", "", "")
	if err != nil {
		t.Fatal(err)
	}
	names, err := (service{db: db}).editionCastNames(ctx, version)
	if err != nil {
		t.Fatal(err)
	}
	question := "阿澪手里的怀表开头与结尾如何呼应？"
	first := domain.Card{ID: "start", Kind: "evidence", Text: "阿澪拿起怀表。"}
	last := domain.Card{ID: "end", Kind: "assertion", AssertionType: "fact", Text: "她的怀表终于向前走了一格。"}
	wrong := "守塔人的怀表终于向前走了一格。"
	cards := []domain.Card{first, last}
	artifact := func(text string, ids ...string) *exploreArtifact {
		return &exploreArtifact{Kind: "answer", Title: question, Items: []exploreArtifactItem{
			{Label: "作品事实", Text: first.Text, CardIDs: []string{first.ID}},
			{Label: "作品事实", Text: text, CardIDs: ids},
		}}
	}
	second := "阿澪手里的怀表终于向前走了一格。"
	a := artifact(second, first.ID, last.ID)
	answer := first.Text + "\n\n" + second
	r, err := finalStoryReply(names, questionStoryGap(question), answer, a, cards)
	if err != nil || r.Answer != answer || r.Artifact != a || r.Artifact.Items[1].Text != second || len(r.Cards) != 2 {
		t.Fatalf("reviewed answer changed: %+v, %v", r, err)
	}

	wrongArtifact := artifact(wrong, last.ID)
	r, err = finalStoryReply(names, questionStoryGap(question), first.Text+"\n\n"+wrong, wrongArtifact, cards)
	if err != nil || r.Answer != domain.StoryGap(question, "story_scope") ||
		len(r.Cards) != 0 || r.Artifact != nil || wrongArtifact.Items[1].Text != wrong {
		t.Fatalf("invalid cast escaped intact or mutated: %+v, %v", r, err)
	}
	for _, tc := range []struct {
		name  string
		body  string
		a     *exploreArtifact
		cards []domain.Card
	}{
		{"reordered", second + "\n\n" + first.Text, a, cards},
		{"unreviewed note", answer + "\n\n关于开头还不能回答。", a, cards},
		{"unreviewed artifact", answer, nil, cards},
		{"discarded card", answer, a, append(cards, domain.Card{ID: "other", Kind: "evidence", Text: "其他原文。"})},
		{"invalid item citation", answer, artifact(second, "unknown"), cards},
		{"unsupported source kind", answer, a, []domain.Card{first, {ID: "end", Kind: "web", Text: last.Text}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, err := finalStoryReply(names, questionStoryGap(question), tc.body, tc.a, tc.cards)
			if err == nil || r.Answer != "" {
				t.Fatalf("invalid review payload was accepted: %+v, %v", r, err)
			}
		})
	}
}
