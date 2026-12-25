// Package companion defines the versioned payload shared by offline production and reader chat.
package companion

import (
	"context"
	"encoding/json"

	q "folio.local/apps/api/content/internal/repository/queries/companion"
	"github.com/jackc/pgx/v5"
)

const SchemaVersion = 1
const PolicyVersion = "companion-pack-v1"

type Member struct {
	Chapter      string          `json:"chapter"`
	Episode      *int            `json:"episode"`
	Position     int             `json:"position"`
	AcceptanceID *int64          `json:"acceptanceId"`
	Title        string          `json:"-"`
	Card         json.RawMessage `json:"-"`
}

type Source struct {
	Edition     string `json:"edition"`
	Chapter     string `json:"chapter,omitempty"`
	Scene       string `json:"scene,omitempty"`
	Block       string `json:"block,omitempty"`
	Person      string `json:"person,omitempty"`
	URL         string `json:"url,omitempty"`
	RetrievedAt string `json:"retrieved_at,omitempty"`
	Digest      string `json:"digest"`
	Text        string `json:"text"`
}

type Manifest struct {
	Members       []Member          `json:"members"`
	Sources       map[string]Source `json:"sources"`
	InputDigest   string            `json:"input_digest"`
	Model         string            `json:"model"`
	PromptVersion string            `json:"prompt_version"`
	ModelCalls    int               `json:"model_calls"`
	SourceGaps    []string          `json:"source_gaps,omitempty"`
}

type Fact struct {
	ID         string   `json:"id"`
	Text       string   `json:"text"`
	SourceRefs []string `json:"source_refs"`
}
type ProductionFact struct {
	Fact
	Topic   string `json:"topic"`
	Entity  string `json:"entity"`
	Edition string `json:"edition"`
	AsOf    string `json:"as_of,omitempty"`
}
type Topic struct {
	Question string   `json:"question"`
	ItemIDs  []string `json:"item_ids"`
}
type Character struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Aliases       []string `json:"aliases"`
	PairNames     []string `json:"pair_names"`
	Facets        []Fact   `json:"facets"`
	Contrast      []Fact   `json:"contrast"`
	SpeakingStyle string   `json:"speaking_style"`
	PortraitRef   string   `json:"portrait_ref,omitempty"`
}
type Predecessor struct {
	EditionID     string `json:"edition_id"`
	Season        string `json:"season"`
	Context       []Fact `json:"context"`
	Relationships []Fact `json:"relationships"`
}
type Base struct {
	Pitch             []Fact           `json:"pitch"`
	Tone              string           `json:"tone"`
	WorldHooks        []Fact           `json:"world_hooks"`
	Predecessors      []Predecessor    `json:"predecessors"`
	Characters        []Character      `json:"characters"`
	HighlightEpisodes []string         `json:"highlight_episodes"`
	Production        []ProductionFact `json:"production"`
	Applicability     string           `json:"applicability"`
	Topics            []Topic          `json:"topics"`
}
type ChainLink struct {
	ID          string   `json:"id"`
	Cause       string   `json:"cause"`
	Action      string   `json:"action"`
	Consequence string   `json:"consequence"`
	SourceRefs  []string `json:"source_refs"`
}
type Scene struct {
	ID         string   `json:"id"`
	SceneRef   string   `json:"scene_ref,omitempty"`
	Action     string   `json:"action"`
	Expression string   `json:"expression,omitempty"`
	Quote      string   `json:"quote,omitempty"`
	Reading    string   `json:"reading,omitempty"`
	SourceRefs []string `json:"source_refs"`
}
type Clue struct {
	ID              string   `json:"id"`
	Detail          string   `json:"detail"`
	Echo            string   `json:"echo,omitempty"`
	CoreMysteryNote string   `json:"core_mystery_note,omitempty"`
	SourceRefs      []string `json:"source_refs"`
}
type Episode struct {
	Summary    string      `json:"summary"`
	Entities   []string    `json:"entities"`
	SearchTags []string    `json:"search_tags"`
	Body       EpisodeBody `json:"body"`
}
type EpisodeBody struct {
	Chain     []ChainLink `json:"chain"`
	Scenes    []Scene     `json:"scenes"`
	Contrasts []Fact      `json:"contrasts"`
	Clues     []Clue      `json:"clues"`
	Topics    []Topic     `json:"topics"`
}
type EpisodePack struct {
	Member
	EpisodeData Episode `json:"pack"`
}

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
