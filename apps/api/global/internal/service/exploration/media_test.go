package exploration

import (
	"context"
	"fmt"
	"testing"

	"folio.local/apps/api/global/internal/testsupport"
	"folio.local/apps/api/global/internal/testsupport/knowledge"
)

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
	scope := FrozenScope{Work: "tidepost", Version: v}
	card := Card{ID: fmt.Sprintf("tidepost/%d/last-ferry/scene/ferry-register", v), Kind: "evidence", Text: "渡船船长"}
	media, err := ResolveMedia(ctx, db, scope, []Card{card}, 2)
	if err != nil || len(media) == 0 || media[0].AfterParagraph != 2 || media[0].Chapter != "last-ferry" || len(media[0].CardIDs) != 1 || media[0].CardIDs[0] != card.ID {
		t.Fatalf("media=%+v err=%v", media, err)
	}
	for _, bad := range []string{
		fmt.Sprintf("tidepost/%d/last-ferry/scene/ferry-register", v+1),
		fmt.Sprintf("another-work/%d/last-ferry/scene/ferry-register", v),
		fmt.Sprintf("tidepost/%d/unpublished/scene/ferry-register", v),
	} {
		got, err := ResolveMedia(ctx, db, scope, []Card{{ID: bad, Kind: "evidence"}}, 1)
		if err != nil || len(got) > 0 {
			t.Fatalf("invalid asset locator %q: %+v %v", bad, got, err)
		}
	}
}
