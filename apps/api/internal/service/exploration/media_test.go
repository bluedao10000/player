package exploration

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"

	"folio.local/apps/api/internal/service/companion"
	"folio.local/apps/api/internal/testsupport"
	"folio.local/apps/api/internal/testsupport/knowledge"
)

func TestArtworkMatchesTheCitedScene(t *testing.T) {
	var asset catalogAsset
	if err := json.Unmarshal([]byte(`{"assetId":"portrait","image":"/art/portrait.png","sourceKind":"editorial","credit":"studio","earliestChapter":"two","firstPosition":2,"reveals":true}`), &asset); err != nil {
		t.Fatal(err)
	}
	if !asset.available(mediaAnchor{ChapterPosition: 2}) || asset.available(mediaAnchor{ChapterPosition: 1}) {
		t.Fatal("use the portrait from the cited chapter, independently of legacy metadata")
	}
	asset.Image = "https://unapproved.example/image.png"
	if asset.available(mediaAnchor{ChapterPosition: 2}) {
		t.Fatal("accepted untrusted artwork")
	}
}

func TestCompanionMediaUsesRealPublishedAnchors(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	v, _, err := ResolveVersion(ctx, db, "tidepost", "last-ferry", "ferry-register")
	if err != nil {
		t.Fatal(err)
	}
	members, err := companion.Members(ctx, db, v)
	if err != nil {
		t.Fatal(err)
	}
	scope := FrozenScope{Work: "tidepost", Version: v, Members: members}
	card := Card{ID: fmt.Sprintf("tidepost/%d/last-ferry/scene/ferry-register", v), Kind: "evidence", Text: "渡船船长"}
	input := MediaInput{Scope: scope, Position: Position{Chapter: "night-courier"}, Question: "回看哪一段？", Paragraph: 2, Cards: []Card{card}}
	result, err := ResolveMedia(ctx, db, input)
	media := PickMedia(input.Question, []MediaResult{result}, nil)
	if err != nil || len(media) == 0 || media[0].AfterParagraph != 2 || media[0].Chapter != "last-ferry" || len(media[0].CardIDs) != 1 || media[0].CardIDs[0] != card.ID {
		t.Fatalf("media=%+v err=%v", media, err)
	}
	for _, bad := range []string{
		fmt.Sprintf("tidepost/%d/last-ferry/scene/ferry-register", v+1),
		fmt.Sprintf("another-work/%d/last-ferry/scene/ferry-register", v),
		fmt.Sprintf("tidepost/%d/unpublished/scene/ferry-register", v),
	} {
		input.Cards = []Card{{ID: bad, Kind: "evidence"}}
		got, err := ResolveMedia(ctx, db, input)
		if err != nil || len(got.Candidates) > 0 {
			t.Fatalf("invalid asset locator %q: %+v %v", bad, got, err)
		}
	}
}

func TestSettingCardsRankAcrossParagraphsAndStayWithinTurnQuota(t *testing.T) {
	first := MediaCandidate{Card: ExplorationMedia{
		ID: "scene-first", Kind: "scene", AfterParagraph: 1, CardIDs: []string{"one"},
		Chapter: "night-courier", Block: "mailbox", SourceHref: "/work/tidepost/chapter/night-courier#reading-mailbox", Quote: "邮筒底下躺着信。",
	}, score: [4]int{3, 0, 0, 1}}
	second := MediaCandidate{Card: ExplorationMedia{
		ID: "scene-later", Kind: "scene", AfterParagraph: 2, CardIDs: []string{"two"},
		Chapter: "night-courier", Block: "departure", SourceHref: "/work/tidepost/chapter/night-courier#reading-departure", Quote: "阿澪把信塞进制服口袋。",
	}, score: [4]int{3, 0, 1, 0}}
	batches := []MediaResult{{Candidates: []MediaCandidate{first}}, {Candidates: []MediaCandidate{second, second}}}
	all := PickMedia("对比两个转折", batches, nil)
	if len(all) != 2 || all[0].ID != first.Card.ID || all[1].ID != second.Card.ID {
		t.Fatalf("compare result = %+v", all)
	}
	one := PickMedia("她怎么把信收了起来？", batches, nil)
	if len(one) != 1 || one[0].ID != second.Card.ID {
		t.Fatalf("ordinary result = %+v", one)
	}
	one = PickMedia("重看", batches, []ExplorationMedia{first.Card, second.Card})
	if len(one) != 0 {
		t.Fatalf("unspecified repeat = %+v", one)
	}
	one = PickMedia("重看阿澪把信塞进制服口袋的那段", batches, []ExplorationMedia{first.Card, second.Card})
	if len(one) != 1 || one[0].ID != second.Card.ID {
		t.Fatalf("named repeat = %+v", one)
	}
}

func TestMediaTitlesUseTheWholeWorkRoster(t *testing.T) {
	roster := []mediaIdentity{
		{MediaPerson: MediaPerson{Slug: "lin", Name: "林晓"}, Role: "北港的驻站工程师、夜勤值班员"},
		{MediaPerson: MediaPerson{Slug: "chen", Name: "陈遥"}, Role: "南港的轮班值班员、林晓的同事"},
		{MediaPerson: MediaPerson{Slug: "qiao", Name: "机轮领航员"}, Role: "熟悉外海水路"},
	}
	people := []mediaIdentity{roster[0], roster[2]}
	base := &companion.Base{Characters: []companion.Character{
		{ID: "lin", Aliases: []string{"小林", "夜行人"}},
		{ID: "chen", Aliases: []string{"夜行人"}},
	}}
	setMediaNames(people, roster, base)
	for _, test := range []struct {
		text string
		want []string
	}{
		{"工程师想去哪里？", []string{"lin"}},
		{"值班员想去哪里？", nil},
		{"小林想去哪里？", []string{"lin"}},
		{"林晓想去哪里？", []string{"lin"}},
		{"夜行人想去哪里？", nil},
		{"领航员想去哪里？", []string{"qiao"}},
	} {
		if got := matchingPeople(test.text, people); !slices.Equal(got, test.want) {
			t.Errorf("matchingPeople(%q) = %v, want %v", test.text, got, test.want)
		}
	}
}

func TestSettingCardsDeduplicateOnlyFullyReusedPortraitsAcrossTurns(t *testing.T) {
	person := func(slug, name, asset string) MediaPerson {
		return MediaPerson{
			Slug: slug, Name: name, Href: "/work/harbor/character/" + slug,
			Art: &MediaArt{AssetID: asset, Image: "/art/" + slug + ".webp", SourceKind: "editorial", Credit: "Folio"},
		}
	}
	one := person("lin", "林晓", "portrait-lin")
	two := person("chen", "陈遥", "portrait-chen")
	common := ExplorationMedia{
		AfterParagraph: 1, CardIDs: []string{"one"}, SourceHref: "/work/harbor/chapter/harbor#reading-dusk",
	}
	portrait := common
	portrait.ID, portrait.Kind, portrait.Person, portrait.Line = "person-lin", "person", &one, "林晓在港口值班。"
	relation := common
	relation.ID, relation.Kind, relation.People = "relation-lin-chen", "relation", []MediaPerson{one, two}
	relation.Phase, relation.Line = "港口", "林晓和陈遥是搭档。"
	relationAtAnotherPhase := relation
	relationAtAnotherPhase.ID = "relation-lin-chen-another-phase"
	relationAtAnotherPhase.Phase = "外海"

	for _, test := range []struct {
		name     string
		previous ExplorationMedia
		next     ExplorationMedia
		want     bool
	}{
		{"person then relation", portrait, relation, true},
		{"person then same person", portrait, portrait, false},
		{"relation then same relation", relation, relation, false},
		{"relation then new phase with both portraits reused", relation, relationAtAnotherPhase, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			batch := MediaResult{Candidates: []MediaCandidate{{Card: test.next}}}
			got := PickMedia("聊聊港口的角色。", []MediaResult{batch}, []ExplorationMedia{test.previous})
			if (len(got) == 1) != test.want || len(got) > 1 {
				t.Fatalf("PickMedia returned %v, want card %t", got, test.want)
			}
		})
	}
}
