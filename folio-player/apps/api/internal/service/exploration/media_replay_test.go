package exploration

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"anime-agent/api/internal/config"
	q "anime-agent/api/internal/repository/queries/companion"
	"anime-agent/api/internal/service/companion"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

var replayBaseline func(context.Context, companion.Queryer, FrozenScope, []Card, int) ([]ExplorationMedia, error)

type mediaReplayCase struct {
	ID, Work, Question string
	Version            int64
	Position           struct {
		ContextKind    string
		Chapter, Scene string
	}
	Reveal          bool `json:"reveal_requested"`
	References      []mediaLocator
	PreviousTargets []struct{ Kind, Target, Phase string }
	BindingError    bool `json:"binding_error"`
}

type mediaReplayPublication struct {
	Work          string              `json:"work"`
	Version       int64               `json:"version"`
	PackDigest    string              `json:"pack_digest"`
	CatalogDigest string              `json:"catalog_digest"`
	SourceDigest  string              `json:"source_digest"`
	Members       []FrozenMember      `json:"members"`
	Catalog       json.RawMessage     `json:"catalog"`
	Chapters      []companion.Chapter `json:"chapters"`
}

func TestMediaReplay(t *testing.T) {
	casesPath := os.Getenv("COMPANION_MEDIA_REPLAY_CASES")
	if casesPath == "" {
		t.Skip("run evals/companion/media_replay.py --all")
	}
	if replayBaseline == nil {
		t.Fatal("expected the 491bf1e baseline source in the Go test overlay")
	}
	var cases []mediaReplayCase
	raw, err := os.ReadFile(casesPath)
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, &cases); err != nil || len(cases) != 40 {
		t.Fatalf("expected 40 cases: %v", err)
	}
	dsn, _ := config.Database()
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || !slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, cfg.Host) {
		t.Fatal("media replay requires local PostgreSQL")
	}
	for _, fallback := range cfg.Fallbacks {
		if fallback.Host != cfg.Host {
			t.Fatal("media replay forbids non-local database fallback")
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	type inputSnapshot struct {
		scope    FrozenScope
		base     companion.Base
		manifest companion.Manifest
		pages    map[string]companion.Chapter
	}
	snapshot := map[string]inputSnapshot{}
	publications := []mediaReplayPublication{}
	fixtureAssets := map[string]string{}
	fixtureVersions := map[string]int64{}
	for _, work := range []struct {
		slug, focus, future, actor, otherActor string
		v, otherV                              int64
	}{
		{"cowboy-bebop-tv", "asteroid-blues", "stray-dog-strut", "spike", "mio", 9, 8},
		{"tidepost", "night-courier", "lighthouse", "mio", "spike", 8, 9},
	} {
		version, _, err := ResolveVersion(ctx, tx, work.slug, work.focus, "")
		if err != nil || version != work.v {
			t.Fatalf("unexpected published version for %s: %d %v", work.slug, version, err)
		}
		members, err := companion.Members(ctx, tx, version)
		if err != nil {
			t.Fatal(err)
		}
		slugs := []string{work.focus, work.future}
		if work.slug == "tidepost" {
			slugs = append(slugs, "last-ferry", "unsent-letter")
		}
		pages, err := companion.Chapters(ctx, tx, work.slug, version, slugs)
		if err != nil || len(pages) != len(slugs) {
			t.Fatalf("published replay pages %s: %d %v", work.slug, len(pages), err)
		}
		var set int64
		if err = tx.QueryRow(ctx, q.ActiveSet, version).Scan(&set); err != nil {
			t.Fatal(err)
		}
		var packDigest string
		current := inputSnapshot{scope: FrozenScope{Work: work.slug, Version: version, Members: members},
			pages: map[string]companion.Chapter{}}
		if err = tx.QueryRow(ctx, q.PackSet, set, version).Scan(&packDigest, &current.manifest, &current.base); err != nil {
			t.Fatal(err)
		}
		for _, page := range pages {
			current.pages[page.Slug] = page
		}
		snapshot[work.slug] = current
		var catalog json.RawMessage
		if err = tx.QueryRow(ctx, fixture.MediaReplayCatalog, version).Scan(&catalog); err != nil {
			t.Fatal(err)
		}
		pageData, err := json.Marshal(pages)
		if err != nil {
			t.Fatal(err)
		}
		publications = append(publications, mediaReplayPublication{
			Work: work.slug, Version: version, PackDigest: packDigest, Members: members, Chapters: pages, Catalog: catalog,
			CatalogDigest: fmt.Sprintf("%x", sha256.Sum256(catalog)), SourceDigest: fmt.Sprintf("%x", sha256.Sum256(pageData)),
		})
		// Counterexamples are committed only to this repeatable-read test
		// transaction. No image is generated, fetched or registered permanently.
		for _, sample := range []struct {
			v                             int64
			kind, target, earliest, label string
			reveals                       bool
		}{
			{version, "portrait", work.actor, work.future, "future", true},
			{version, "portrait", work.otherActor, "", "other-version", false},
		} {
			digest := fmt.Sprintf("%x", sha256.Sum256([]byte(work.slug+"/"+sample.label)))
			if _, err = tx.Exec(ctx, fixture.MediaReplayPortrait,
				sample.v, sample.kind, sample.target, digest, "/art/replay-"+sample.label+".webp", "/work/"+work.slug,
				sample.earliest, sample.reveals); err != nil {
				t.Fatal(err)
			}
			fixtureAssets[digest] = sample.label
			fixtureVersions[digest] = sample.v
		}
		if work.slug == "tidepost" {
			for _, sample := range []struct{ chapter, scene, block, label string }{
				{"last-ferry", "ferry-register", "missing-ticket", "guide"},
				{"night-courier", "unstamped-letter", "mailbox", "wrong-segment"},
			} {
				digest := fmt.Sprintf("%x", sha256.Sum256([]byte(work.slug+"/"+sample.label)))
				if _, err = tx.Exec(ctx, fixture.MediaReplayScene,
					version, strings.Join([]string{sample.chapter, sample.scene, sample.block}, "/"), digest, "/art/replay-"+sample.label+".webp",
					"/work/"+work.slug+"/scene/"+sample.scene, sample.chapter, sample.scene); err != nil {
					t.Fatal(err)
				}
				fixtureAssets[digest] = sample.label
				fixtureVersions[digest] = version
				if sample.label == "wrong-segment" {
					if _, err = tx.Exec(ctx, fixture.MediaReplaySetFixtureStatus, digest, "withdrawn"); err != nil {
						t.Fatal(err)
					}
				}
			}
		}
	}
	type result struct {
		ID         string             `json:"id"`
		Paragraphs []string           `json:"paragraphs"`
		Bindings   []Card             `json:"bindings"`
		Baseline   []ExplorationMedia `json:"baseline"`
		Current    []ExplorationMedia `json:"current"`
		Reasons    []string           `json:"reasons"`
		BaselineMS float64            `json:"baseline_ms"`
		MediaMS    float64            `json:"media_ms"`
	}
	var results []result
	for _, item := range cases {
		current := snapshot[item.Work]
		if item.ID == "tidepost-wrong-cover" {
			for digest, label := range fixtureAssets {
				if label == "wrong-segment" {
					if _, err = tx.Exec(ctx, fixture.MediaReplaySetFixtureStatus, digest, "published"); err != nil {
						t.Fatal(err)
					}
				}
			}
		}
		if current.scope.Version != item.Version {
			t.Fatalf("%s is not in the frozen version", item.ID)
		}
		var cards []Card
		var paragraphs []string
		for _, ref := range item.References {
			page := current.pages[ref.Chapter]
			index := slices.IndexFunc(page.Passages(), func(p companion.Passage) bool { return p.Key == ref.Block })
			prefix := fmt.Sprintf("%s/%d/%s/", item.Work, item.Version, ref.Chapter)
			if index < 0 {
				if !item.BindingError {
					t.Fatalf("%s missing frozen passage %s/%s", item.ID, ref.Chapter, ref.Block)
				}
				cards = append(cards, Card{ID: prefix + "evidence/" + ref.Block, Kind: "evidence", Text: "", Href: readerChapterHref(item.Work, ref.Chapter, page.Card)})
				continue
			}
			pass := page.Passages()[index]
			anchor := "reading-" + pass.Key
			if len(pass.Anchors) > 0 {
				anchor = pass.Anchors[0]
			}
			card := Card{ID: prefix + "evidence/" + pass.Key, Kind: "evidence", Text: pass.Text, Href: readerChapterHref(item.Work, ref.Chapter, page.Card) + "#" + anchor}
			if item.ID == "bebop-bait" || item.ID == "tidepost-letter" {
				for key, source := range current.manifest.Sources {
					if source.Chapter == ref.Chapter && source.Block == ref.Block && source.Scene == "" {
						card.ID = prefix + "evidence/companion-" + key
						card.EvidenceIDs = []string{prefix + "evidence/block/" + ref.Block}
						break
					}
				}
				if len(card.EvidenceIDs) == 0 {
					t.Fatalf("%s has no frozen companion manifest ref", item.ID)
				}
			}
			cards = append(cards, card)
			paragraphs = append(paragraphs, pass.Text)
		}
		start := time.Now()
		legacy, err := replayBaseline(ctx, tx, current.scope, cards, 1)
		baselineMS := float64(time.Since(start).Microseconds()) / 1000
		if err != nil {
			t.Fatalf("%s baseline: %v", item.ID, err)
		}
		paragraph := strings.Join(paragraphs, " ")
		start = time.Now()
		pool, err := ResolveMedia(ctx, tx, MediaInput{Scope: current.scope, Question: item.Question, Text: paragraph, Paragraph: 1,
			Position: Position{Kind: item.Position.ContextKind, Chapter: item.Position.Chapter, Scene: item.Position.Scene},
			Cards:    cards, Base: &current.base, Reveal: item.Reveal})
		mediaMS := float64(time.Since(start).Microseconds()) / 1000
		if err != nil {
			t.Fatalf("%s production query: %v", item.ID, err)
		}
		var seen []ExplorationMedia
		for _, previous := range item.PreviousTargets {
			phase := previous.Phase
			if previous.Target == "spike" {
				phase += "@asteroid-blues/"
			} else {
				phase += "@/"
			}
			seen = append(seen, ExplorationMedia{ID: mediaID(item.Version, previous.Kind, previous.Target, phase)})
		}
		picked := PickMedia(item.Question, []MediaResult{pool}, seen)
		if len(picked) == 0 && len(pool.Candidates) > 0 {
			pool.Reasons = append(pool.Reasons, "normal_empty")
		}
		results = append(results, result{item.ID, []string{paragraph}, cards, legacy, picked, pool.Reasons, baselineMS, mediaMS})
	}
	// Force the query to wait and verify that the production deadline cancels
	// the database request, with no fallback media inserted.
	timeoutDB := delayedMediaQuery{tx}
	probe := cases[0]
	current := snapshot[probe.Work]
	timeoutStart := time.Now()
	_, err = ResolveMedia(ctx, timeoutDB, MediaInput{Scope: current.scope, Question: probe.Question,
		Paragraph: 1, Position: Position{Chapter: probe.Position.Chapter}, Cards: results[0].Bindings})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("media query deadline: %v", err)
	}
	path := os.Getenv("COMPANION_MEDIA_REPLAY_RESULT")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err = json.NewEncoder(f).Encode(map[string]any{"cases": results, "publications": publications, "fixture_assets": fixtureAssets, "fixture_versions": fixtureVersions, "timeout_cancelled": true, "timeout_ms": float64(time.Since(timeoutStart).Microseconds()) / 1000}); err != nil {
		t.Fatal(err)
	}
}

type delayedMediaQuery struct{ companion.Queryer }

func (q delayedMediaQuery) QueryRow(ctx context.Context, _ string, _ ...any) pgx.Row {
	return q.Queryer.QueryRow(ctx, fixture.MediaReplayDelay)
}
