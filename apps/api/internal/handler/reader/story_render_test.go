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
