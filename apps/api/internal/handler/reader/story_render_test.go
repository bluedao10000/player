package reader

import (
	"testing"

	domain "anime-agent/api/internal/service/exploration"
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
