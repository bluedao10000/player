package exploration

import (
	"reflect"
	"testing"

	"folio.local/apps/api/internal/service/companion"
)

func TestEpisodeSelectionRanksExplicitAliasesTagsAndHighlights(t *testing.T) {
	a, b, c, d := 1, 2, 3, 4
	members := []companion.Member{{Chapter: "one", Episode: &a}, {Chapter: "two", Episode: &b}, {Chapter: "three", Episode: &c}, {Chapter: "four", Episode: &d}}
	base := &companion.Base{HighlightEpisodes: []string{"one", "two"}, Characters: []companion.Character{{ID: "maomao", Name: "猫猫", Aliases: []string{"小猫"}, PairNames: []string{"猫壬"}}}}
	packs := []companion.EpisodePack{
		{Member: members[1], EpisodeData: companion.Episode{SearchTags: []string{"铃铛"}}},
		{Member: members[2], EpisodeData: companion.Episode{Entities: []string{"maomao"}}},
	}
	cases := []struct {
		question string
		pos      Position
		want     []string
	}{
		{"第 4 集猫壬和铃铛", Position{Kind: "work", Chapter: "one"}, []string{"four", "two", "three", "one"}},
		{"小猫那个眼神", Position{Kind: "work", Chapter: "one"}, []string{"three", "one", "two"}},
		{"安利一下", Position{Kind: "work", Chapter: "four"}, []string{"one", "two"}},
		{"前因后果", Position{Kind: "chapter", Chapter: "two"}, []string{"two"}},
		{"下一集呢", Position{Kind: "scene", Chapter: "one"}, []string{"one", "two"}},
		{"大结局呢", Position{Kind: "chapter", Chapter: "two"}, []string{"two", "four", "one"}},
		{"上一集去哪了", Position{Kind: "scene", Chapter: "three"}, []string{"three", "two", "one"}},
	}
	for _, test := range cases {
		if got := selectEpisodes(test.question, test.pos, members, packs, base); !reflect.DeepEqual(got, test.want) {
			t.Errorf("%q: %v want %v", test.question, got, test.want)
		}
	}
}

func TestEvidenceTitleDoesNotExposeChapterKey(t *testing.T) {
	for input, want := range map[string]string{"蝗 · 全剧第 49 话": "蝗 · 全剧第 49 话", "locusts": "回看这一段", "": "回看这一段", "Asteroid Blues": "Asteroid Blues"} {
		if got := evidenceTitle("locusts", input); got != want {
			t.Errorf("title %q, want %q", got, want)
		}
	}
}
