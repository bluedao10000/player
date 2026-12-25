// Package companion defines the versioned payload shared by offline production and reader chat.
package companion

import (
	"context"
	"encoding/json"
	core "folio.local/apps/agent/companion"

	q "folio.local/apps/api/global/internal/repository/queries/companion"
	"github.com/jackc/pgx/v5"
)

const SchemaVersion = 1
const PolicyVersion = "companion-pack-v1"

type Member = core.Member
type Source = core.Source
type Manifest = core.Manifest
type Fact = core.Fact
type ProductionFact = core.ProductionFact
type Topic = core.Topic
type Character = core.Character
type Predecessor = core.Predecessor
type Base = core.Base
type ChainLink = core.ChainLink
type Scene = core.Scene
type Clue = core.Clue
type Episode = core.Episode
type EpisodeBody = core.EpisodeBody
type EpisodePack = core.EpisodePack
type Queryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func Members(ctx context.Context, db Queryer, version int64) ([]Member, error) {
	rows, err := db.Query(ctx, q.Members, version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	members := []Member{}
	for rows.Next() {
		var m Member
		if err := rows.Scan(&m.Chapter, &m.Episode, &m.Position, &m.Title, &m.AcceptanceID, &m.Card); err != nil {
			return nil, err
		}
		members = append(members, m)
	}
	return members, rows.Err()
}

type Passage struct {
	Key     string   `json:"key"`
	Text    string   `json:"text"`
	Anchors []string `json:"anchors"`
}
type Chapter struct {
	Slug           string            `json:"slug"`
	Card           json.RawMessage   `json:"chapter"`
	Scenes         []json.RawMessage `json:"scenes"`
	SceneMaterial  []json.RawMessage `json:"scene_material"`
	ReaderPassages []Passage         `json:"reader_passages"`
	Blocks         []Passage         `json:"blocks"`
}

func (c Chapter) Passages() []Passage {
	if len(c.ReaderPassages) > 0 {
		return c.ReaderPassages
	}
	return c.Blocks
}
func Chapters(ctx context.Context, db Queryer, work string, v int64, slugs []string) ([]Chapter, error) {
	rows, err := db.Query(ctx, q.PublicChapters, work, v, slugs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var chapters []Chapter
	for rows.Next() {
		var chapter Chapter
		var raw []byte
		if err = rows.Scan(&chapter.Slug, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &chapter); err != nil {
			return nil, err
		}
		chapters = append(chapters, chapter)
	}
	return chapters, rows.Err()
}
func Episodes(ctx context.Context, db Queryer, set int64) ([]EpisodePack, error) {
	rows, err := db.Query(ctx, q.Episodes, set)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	packs := []EpisodePack{}
	for rows.Next() {
		var p EpisodePack
		if err = rows.Scan(&p.Chapter, &p.Member.Episode, &p.Position, &p.EpisodeData.Summary, &p.EpisodeData.Entities, &p.EpisodeData.SearchTags, &p.EpisodeData.Body); err != nil {
			return nil, err
		}
		packs = append(packs, p)
	}
	return packs, rows.Err()
}
