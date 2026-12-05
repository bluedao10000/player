package exploration

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

func TestMediaLocatorAndSafeAssetReferences(t *testing.T) {
	scope := FrozenScope{Work: "tidepost", Version: 2}
	card := Card{Kind: "assertion", ID: "tidepost/2/assertion/35", Href: "/story/night-courier#passage-unstamped-letter",
		EvidenceIDs: []string{"tidepost/2/night-courier/evidence/mailbox", "tidepost/2/last-ferry/evidence/block/waiting", "other/2/last-ferry/evidence/block/waiting"}}
	want := []mediaLocator{{chapter: "night-courier", block: "mailbox", scene: "unstamped-letter"}, {chapter: "last-ferry", block: "waiting"}}
	if got := cardLocations(scope, card); !slices.Equal(got, want) {
		t.Fatalf("locators=%+v", got)
	}
	for _, raw := range []string{"//example.test/a.webp", "https://example.test/a.webp?token=fixture", "http://example.test/a.webp", "javascript:fixture", "/art/../fixture"} {
		if mediaImage(raw) != "" {
			t.Errorf("accepted unsafe image %q", raw)
		}
	}
	if mediaID(2, "still", mediaImageKey("/art/pick.webp")) != mediaID(2, "still", mediaImageKey("art/pick.webp")) {
		t.Fatal("equivalent asset references produced different media IDs")
	}
}

func TestMediaResolverNativeScope(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	version, _, err := ResolveVersion(ctx, db, "tidepost", "night-courier", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{fixture.SeedCompanionStills, fixture.SeedCompanionLateScene} {
		if _, err := db.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	prefix := fmt.Sprintf("tidepost/%d/", version)
	scope := FrozenScope{Work: "tidepost", Version: version, EffectiveChapter: "unsent-letter",
		Members: []FrozenMember{{Chapter: "night-courier"}, {Chapter: "last-ferry"}, {Chapter: "unsent-letter"}}}
	refs := []Card{
		{Kind: "scene", ID: prefix + "night-courier/scene/unstamped-letter", Text: "红邮筒里有没贴邮票的信。"},
		{Kind: "scene", ID: prefix + "last-ferry/scene/ferry-register", Text: "渡船船长和阿澪在渡口核对名册。"},
	}
	got, err := ResolveMedia(ctx, tx, scope, refs, nil, 2)
	if err != nil || len(got) != 3 || got[0].Image != "/art/phase3-mailbox.webp" ||
		got[1].Image != "/art/phase3-ferry.webp" || got[1].AfterParagraph != 2 ||
		got[2].Kind != "cast_strip" || len(got[2].People) != 2 {
		t.Fatalf("cross-chapter media=%+v err=%v", got, err)
	}
	fallback, err := ResolveMedia(ctx, tx, scope, []Card{{ID: prefix + "unsent-letter/evidence/block/shelf"}}, nil, 1)
	if err != nil || len(fallback) != 1 || fallback[0].Origin != "chapter" || fallback[0].Image != "/art/phase3-unsent.webp" {
		t.Fatalf("chapter fallback=%+v err=%v", fallback, err)
	}

	scope.EffectiveChapter = "night-courier"
	scope.Members = scope.Members[:1]
	futureCard := Card{ID: prefix + "night-courier/scene/phase3-late-scene", Kind: "scene", Text: "阿澪发现了黑珊瑚徽章。"}
	sharedBlock := Card{ID: prefix + "night-courier/scene/phase3-shared-block", Kind: "scene", Text: "阿澪找到了暗钥。"}
	scope.ReadingAnchor = "passage-unstamped-letter"
	hidden, err := ResolveMedia(ctx, tx, scope, []Card{sharedBlock}, []string{"阿澪"}, 1)
	if err != nil || len(hidden) > 0 {
		t.Fatalf("a later scene in the same block supplied media: %+v / %v", hidden, err)
	}
	guard, err := ReadCompanionScope(ctx, tx, scope)
	if err != nil || guard.permits("阿澪说过暗钥藏处。") || guard.permits("第九十九集。") || !guard.permits("阿澪在红邮筒旁。") {
		t.Fatalf("same-block output boundary: %+v / %v", guard, err)
	}
	coverCard := Card{ID: prefix + "night-courier/evidence/block/inscription"}
	for _, test := range []struct{ anchor, question, scene string }{
		{anchor: "reading-inscription"},
		{anchor: "unresolved"},
		{question: "电影开场发生了什么？"},
		{scene: "unstamped-letter"},
	} {
		scope.ReadingAnchor, scope.Question, scope.EffectiveScene = test.anchor, test.question, test.scene
		media, err := ResolveMedia(ctx, tx, scope, []Card{futureCard, coverCard, refs[1]}, nil, 2)
		if err != nil || len(media) != 0 {
			t.Fatalf("partial scope %+v leaked media %+v / %v", test, media, err)
		}
	}
	scope.EffectiveScene = ""
	scope.ReadingAnchor = "reading-mailbox"
	web := Card{ID: "web/cast", Kind: "web", Text: "阿澪 · 配音：示例演员"}
	portrait, err := ResolveMedia(ctx, tx, scope, []Card{web}, []string{"阿澪的声优是谁？"}, 1)
	if err != nil || len(portrait) != 1 || portrait[0].Kind != "character_card" || portrait[0].Person.Portrait != "/art/mio.webp" ||
		!slices.Equal(portrait[0].CardIDs, []string{web.ID}) || strings.Contains(portrait[0].Line, "夜班邮差") {
		t.Fatalf("web portrait=%+v err=%v", portrait, err)
	}
	for question, want := range map[string]bool{"湿透的童鞋是什么？": true, "黑珊瑚徽章是谁的？": true,
		"渡船船长是谁？": true, "渡船船长在渡口发现了什么？": true, "阿澪的配音是谁？": false, "阿澪的身高是多少？": false, "铱星密码是多少？": false} {
		if got, err := FutureEvidenceExists(ctx, tx, scope, question); err != nil || got != want {
			t.Errorf("future match %q = %v, %v, want %v", question, got, err, want)
		}
	}
}

func TestMediaResolverAcceptedPicksAndExtensionBeats(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	for _, query := range []string{fixture.SeedOpsSyncRuns, fixture.SeedOpsWorlds, fixture.SeedCompletenessExamples} {
		if _, err := db.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	version, _, err := ResolveVersion(ctx, db, "cowboy-bebop-tv", "cb-chapter-1", "")
	if err != nil {
		t.Fatal(err)
	}
	var base, extension int64
	if err := db.QueryRow(ctx, fixture.SeedCompanionPick, version).Scan(&base); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, fixture.SeedCompanionExtensionPick, version).Scan(&extension); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, fixture.SeedCompanionExtensionAppearance); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, fixture.SeedCompanionRecurringPerson, version); err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	scope := FrozenScope{Work: "cowboy-bebop-tv", Version: version, EffectiveChapter: "cb-chapter-1",
		ReadingAnchor: "passage-cb-scene-1", Members: []FrozenMember{{Chapter: "cb-chapter-1", Episode: 1, AcceptanceID: &base}}}
	for question, want := range map[string]bool{"斯派克的配音是谁？": false, "Extra A 的声优是谁？": true} {
		if got, err := FutureEvidenceExists(ctx, tx, scope, question); err != nil || got != want {
			t.Errorf("future match %q = %v, %v, want %v", question, got, err, want)
		}
	}
	prefix := fmt.Sprintf("cowboy-bebop-tv/%d/", version)
	first := Card{ID: prefix + "cb-chapter-1/evidence/fixture", Href: "/work/cowboy-bebop-tv/chapter/cb-chapter-1#passage-cb-scene-1"}
	last := Card{ID: prefix + "cb-chapter-1/evidence/final"}
	assertStill := func(wantOrigin, wantImage string, cards ...Card) {
		t.Helper()
		got, err := ResolveMedia(ctx, tx, scope, cards, nil, 1)
		if err != nil || len(got) != 1 || got[0].Origin != wantOrigin || got[0].Image != wantImage {
			t.Fatalf("stills=%+v error=%v, wanted %s %s", got, err, wantOrigin, wantImage)
		}
	}
	assertStill("pick", "/art/phase3-opening-pick.webp", first, last)
	if _, err := tx.Exec(ctx, fixture.SeedCompanionPickSceneImage); err != nil {
		t.Fatal(err)
	}
	assertStill("scene", "/art/phase3-opening-scene.webp", first, last)

	scope.EffectiveChapter = "phase2-extension-3"
	scope.ReadingAnchor = "reading-arrival"
	scope.Members = append(scope.Members, FrozenMember{Chapter: "phase2-extension-3", Episode: 3, AcceptanceID: &extension})
	arrival := Card{ID: prefix + "phase2-extension-3/evidence/arrival"}
	reveal := Card{ID: prefix + "phase2-extension-3/scene/phase2-extension-scene-3", Text: "Extra A uncovers a hidden pocket watch."}
	assertStill("pick", "/art/phase3-extension-opening.webp", arrival, reveal)
	names, err := VisibleCharacterNames(ctx, tx, scope, "Extra A")
	if err != nil || len(names) != 0 {
		t.Fatalf("cast appeared before their beat: %v, %v", names, err)
	}
	scope.ReadingAnchor = "passage-phase2-extension-scene-3"
	got, err := ResolveMedia(ctx, tx, scope, []Card{reveal}, nil, 1)
	if err != nil || len(got) != 2 ||
		!slices.ContainsFunc(got, func(m ExplorationMedia) bool {
			return m.Kind == "still" && m.Origin == "scene" && m.Image == "/art/phase3-extension-reveal.webp"
		}) ||
		!slices.ContainsFunc(got, func(m ExplorationMedia) bool { return m.Kind == "character_card" && m.Person.Name == "Extra A" }) {
		t.Fatalf("unlocked extension media=%+v err=%v", got, err)
	}
	names, err = VisibleCharacterNames(ctx, tx, scope, "Extra A")
	if err != nil || len(names) != 1 || names[0].Name != "Extra A" {
		t.Fatalf("verified extension cast=%v, %v", names, err)
	}
}
