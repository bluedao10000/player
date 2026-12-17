package dialogueeval

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	queries "anime-agent/api/internal/repository/queries/companion"
	site "anime-agent/api/internal/service/companion"
	player "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/testsupport"
	"anime-agent/api/internal/testsupport/fixtures"
	"folio.local/agent/companion"
	"folio.local/agent/roleplay"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type sceneReplay struct {
	db      *pgxpool.Pool
	entries map[string]sceneReplayEntry
}

type sceneReplayEntry struct {
	binding reviewedBinding
	cutJSON []byte
	cut     cut
}

func newSceneReplay(t *testing.T, source *pgxpool.Pool, bundle reviewedBundle) (*sceneReplay, error) {
	t.Helper()
	if source == nil || strings.TrimSpace(os.Getenv("KNOWLEDGE_TEST_DATABASE_URL")) == "" {
		return nil, errors.New("scene replay needs a read-only source and an isolated PostgreSQL test database")
	}
	if len(bundle.Bindings) == 0 || len(bundle.Bindings) != len(bundle.Cuts) {
		return nil, errors.New("scene replay requires a binding for each reviewed cut")
	}
	entries := make(map[string]sceneReplayEntry, len(bundle.Bindings))
	err := pgx.BeginTxFunc(t.Context(), source, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		for anchor, binding := range bundle.Bindings {
			c := bundle.Cuts[anchor]
			if err := verifySceneSource(t.Context(), tx, bundle, binding, c); err != nil {
				return fmt.Errorf("reviewed scene %s: %w", anchor, err)
			}
			raw, err := json.Marshal(c)
			if err != nil {
				return err
			}
			entries[anchor] = sceneReplayEntry{binding: binding, cutJSON: raw}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &sceneReplay{db: testsupport.Database(t), entries: entries}, nil
}

func (s *sceneReplay) entry(anchor string, c cut) (sceneReplayEntry, error) {
	entry, exists := s.entries[anchor]
	raw, err := json.Marshal(c)
	if err != nil {
		return sceneReplayEntry{}, err
	}
	if !exists || !bytes.Equal(raw, entry.cutJSON) {
		return sceneReplayEntry{}, errors.New("scene replay requires the exact verified cut")
	}
	if err := json.Unmarshal(entry.cutJSON, &entry.cut); err != nil {
		return sceneReplayEntry{}, err
	}
	return entry, nil
}

func verifySceneSource(ctx context.Context, tx pgx.Tx, bundle reviewedBundle, b reviewedBinding, c cut) error {
	anchor := "passage-" + b.Scene
	href := "/work/" + b.WorkSlug + "/chapter/" + b.Chapter + "#" + anchor
	if b.WorkSlug != bundle.WorkSlug || b.Version != bundle.Version || b.Revision != bundle.Revision ||
		!roleplay.ValidSlug(b.WorkSlug) || !roleplay.ValidSlug(b.Chapter) || !roleplay.ValidSlug(b.Scene) ||
		b.Version <= 0 || b.Revision <= 0 || b.Episode <= 0 || b.Scene != c.Scene.ID ||
		b.Source != href || c.Source != href || b.Character != c.Scene.Character || !roleplay.ValidSlug(b.Character) ||
		len(c.Facts) == 0 || !nonblank(c.Facts...) {
		return errors.New("invalid reviewed scene identity")
	}
	// Send only identity fields to the source database. The query returns a
	// boolean and never transfers raw page, passage, cast, or pack content.
	var match bool
	err := tx.QueryRow(ctx, fixtures.VerifyDialogueSceneSource, b.WorkSlug, b.Version, b.Revision, b.Chapter, b.Scene, b.Episode, anchor, href, b.Character).Scan(&match)
	if err != nil {
		return fmt.Errorf("read published scene identity: %w", err)
	}
	if !match {
		return errors.New("publication, scene cast, or passage anchor does not match the reviewed binding")
	}
	return nil
}

// Stage each cut in its own transaction. The live Player query runs over the
// standard migrated tables, with no raw publications in the separate schema.
func (s *sceneReplay) readContext(ctx context.Context, entry sceneReplayEntry, r request, consent bool) (player.Context, error) {
	b, c := entry.binding, entry.cut
	scope := player.FrozenScope{Work: b.WorkSlug, Version: b.Version}
	position := player.Position{Kind: "scene", Chapter: b.Chapter, Scene: b.Scene, Anchor: "passage-" + b.Scene}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return player.Context{}, err
	}
	defer tx.Rollback(context.Background())

	edition := fmt.Sprintf("%s@%d", b.WorkSlug, b.Version)
	if err := stageReplayWorld(ctx, tx, b.WorkSlug, b.Version, b.Revision, c.Scene.Label, edition); err != nil {
		return player.Context{}, err
	}
	pages := replayPages(b, c, position.Anchor)
	if _, err := tx.Exec(ctx, fixtures.InsertDialogueScenePublication,
		b.WorkSlug, b.Revision, sha256Hex(entry.cutJSON), pages); err != nil {
		return player.Context{}, err
	}

	sources := make(map[string]companion.Source, len(c.Facts))
	base := companion.Base{Topics: make([]companion.Topic, 3)}
	body := companion.EpisodeBody{Topics: make([]companion.Topic, 3)}
	for i, fact := range c.Facts {
		ref := fmt.Sprintf("reviewed-%d", i+1)
		sources[ref] = companion.Source{Edition: edition, Chapter: b.Chapter, Scene: b.Scene, Block: b.Scene, Text: fact}
		body.Scenes = append(body.Scenes, companion.Scene{ID: ref, Action: fact, SourceRefs: []string{ref}})
	}
	var setID int64
	if err := tx.QueryRow(ctx, queries.StageSet, b.Version, sha256Hex(entry.cutJSON), companion.Manifest{Sources: sources}, base).Scan(&setID); err != nil {
		return player.Context{}, err
	}
	if _, err := tx.Exec(ctx, queries.StageEpisode, setID, b.Chapter, b.Episode, b.Episode, c.Scene.Label, []string{}, []string{}, body); err != nil {
		return player.Context{}, err
	}
	material, err := player.ReadContext(ctx, tx, scope, &setID, position, r.Question, r.Prior.History, consent)
	if err != nil {
		return player.Context{}, err
	}
	if material.Title != c.Scene.Label || material.Edition != edition || material.Intro != "" || material.PackMiss ||
		len(material.Episodes) != 1 || len(material.Passages) != 1 ||
		len(material.Sources) != len(c.Facts)+1 || len(material.Focus) == 0 {
		return player.Context{}, errors.New("Player did not resolve the approved scene, pack, and sources")
	}
	for _, ref := range material.Sources {
		if ref.Card.Href != b.Source {
			return player.Context{}, errors.New("Player citation does not resolve to the approved passage")
		}
	}
	return material, nil
}

func replayPages(b reviewedBinding, c cut, anchor string) map[string]any {
	return map[string]any{
		"members": []map[string]any{{"slug": b.Chapter, "episode": b.Episode, "position": b.Episode, "title": c.Scene.Label, "card": map[string]string{}}},
		"chapter/" + b.Chapter: map[string]any{
			"chapter":         map[string]string{"slug": b.Chapter},
			"reader_passages": []site.Passage{{Key: b.Scene, Text: strings.Join(c.Facts, "\n"), Anchors: []string{anchor}}},
		},
		"scene/" + b.Scene: map[string]any{
			"chapter":    map[string]string{"slug": b.Chapter},
			"scene":      map[string]string{"slug": b.Scene, "title": c.Scene.Label},
			"scene_cast": []map[string]string{{"slug": c.Scene.Character}},
			"return_to":  map[string]string{"block_key": b.Scene, "href": c.Source},
		},
	}
}

func stageReplayWorld(ctx context.Context, tx pgx.Tx, work string, version, revision int64, title, edition string) error {
	_, err := tx.Exec(ctx, fixtures.StageDialogueReplayWorld, work, version, revision, title, edition)
	return err
}
