package reader

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/testsupport"
	"github.com/jackc/pgx/v5"
)

type explorationGoldenCase struct {
	ID, Question, Chapter, Scene, Tool, Query string
	VersionOffset                             int64
	RejectScope                               bool
	Expected                                  []struct{ Suffix, Kind, Text, Path string }
}

func loadExplorationGolden(t *testing.T) []explorationGoldenCase {
	t.Helper()
	raw, err := os.ReadFile("testdata/exploration_golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []explorationGoldenCase
	if err = json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) != 10 {
		t.Fatalf("want ten golden cases, got %d", len(cases))
	}
	return cases
}

func (c explorationGoldenCase) assertCards(t *testing.T, version int64, cards []domain.Card) {
	t.Helper()
	if len(cards) != len(c.Expected) {
		t.Fatalf("expected %d cards, got %+v", len(c.Expected), cards)
	}
	for i, want := range c.Expected {
		card := cards[i]
		source := "local:worlddata/tidepost.json · manifest"
		if want.Kind == "evidence" {
			source += " · " + c.Chapter + "/" + strings.TrimPrefix(want.Suffix, "evidence/block/")
		}
		id := fmt.Sprintf("tidepost/%d/%s/%s", version, c.Chapter, want.Suffix)
		if card.ID != id || card.Kind != want.Kind || card.Href != want.Path || card.Source != source || !strings.Contains(card.Text, want.Text) {
			t.Errorf("want %s with %q at %s cited by %s, got %+v", id, want.Text, want.Path, source, card)
		}
	}
}

func TestExplorationGoldenKnowledge(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	version, _, err := domain.ResolveVersion(ctx, db, "tidepost", "", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range loadExplorationGolden(t) {
		t.Run(tc.ID, func(t *testing.T) {
			cards, err := domain.LookupVersion(ctx, db, "tidepost", tc.Chapter, tc.Scene, tc.Tool, tc.Query, version+tc.VersionOffset)
			if tc.RejectScope {
				if !errors.Is(err, pgx.ErrNoRows) || len(cards) != 0 {
					t.Fatalf("want rejected version with no cards, got %+v, %v", cards, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			tc.assertCards(t, version, cards)
		})
	}
}
