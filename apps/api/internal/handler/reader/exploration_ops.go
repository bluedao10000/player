package reader

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"folio.local/apps/agent/roleplay"
	q "folio.local/apps/api/internal/repository/queries/reader"
	domain "folio.local/apps/api/internal/service/exploration"
	"folio.local/apps/api/internal/service/opschapter"
	"github.com/jackc/pgx/v5"
)

// Use the published episode introduction and paragraphs. Questions, editorial choices,
// next_chapter and private roleplay notes are not evidence.
type opsGuide struct {
	Kind string `json:"content_kind"`
	Work struct {
		Slug, Title string
		Edition     string `json:"edition_label"`
	}
	Chapter struct {
		Slug, Title, Href string
		Intro             string `json:"intro,omitempty"`
		Episode           int
		State             string `json:"read_state"`
	}
	Blocks []struct{ Key, Text string }
}

func readGuide(ctx context.Context, work, chapter string) (*opsGuide, error) {
	if !roleplay.ValidSlug(work) || !roleplay.ValidSlug(chapter) || !strings.HasPrefix(chapter, "episode-") {
		return nil, pgx.ErrNoRows
	}
	raw, err := opschapter.Read(ctx, "worlds/"+work+"/chapters/"+chapter)
	if errors.Is(err, opschapter.ErrMissing) {
		return nil, pgx.ErrNoRows
	}
	if err != nil {
		return nil, err
	}
	var g opsGuide
	if json.Unmarshal(raw, &g) != nil || g.Kind != "editorial_guide" || g.Work.Slug != work || g.Work.Title == "" ||
		g.Chapter.State != "readable" || g.Chapter.Slug != chapter || g.Chapter.Episode < 1 || chapter != "episode-"+strconv.Itoa(g.Chapter.Episode) ||
		g.Chapter.Href != "/work/"+work+"/chapter/"+chapter || len(g.Blocks) == 0 {
		return nil, pgx.ErrNoRows
	}
	seen := map[string]bool{}
	for _, b := range g.Blocks {
		if !roleplay.ValidSlug(b.Key) || seen[b.Key] || strings.TrimSpace(b.Text) == "" {
			return nil, pgx.ErrNoRows
		}
		seen[b.Key] = true
	}
	return &g, nil
}

func (g *opsGuide) digest() string {
	raw, _ := json.Marshal(g)
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

func (g *opsGuide) version(ctx context.Context, db sceneQuerier) (int64, error) {
	var v int64
	err := db.QueryRow(ctx, q.Exploration["OpsVersion"], g.Work.Slug, g.Chapter.Slug, g.Chapter.Episode).Scan(&v)
	return v, err
}

// Jobs accepted before introductions were included can only use the
// original paragraphs. Never attach an introduction that was not frozen.
func (g opsGuide) paragraphsOnly() opsGuide {
	g.Chapter.Intro = ""
	return g
}

func (g *opsGuide) frozen() json.RawMessage {
	member := map[string]any{"chapter": g.Chapter.Slug, "episode": g.Chapter.Episode, "position": g.Chapter.Episode, "opsDigest": g.digest()}
	if g.Chapter.Intro != "" {
		old := g.paragraphsOnly()
		member["opsBodyDigest"] = old.digest()
	}
	raw, _ := json.Marshal([]map[string]any{member})
	return raw
}

func (s service) explorePosition(ctx context.Context, work string, in exploreInput) (string, *opsGuide, error) {
	chapter, err := domain.ResolveScope(ctx, s.db, work, in.Chapter, in.Scene)
	if !errors.Is(err, pgx.ErrNoRows) || in.Scene != "" || exploreKind(in, "work") != "chapter" {
		return chapter, nil, err
	}
	g, err := readGuide(ctx, work, in.Chapter)
	if err != nil {
		return "", nil, err
	}
	_, err = g.version(ctx, s.db)
	return in.Chapter, g, err
}

func (g *opsGuide) material(job ExplorationJob, position domain.Position, history []domain.HistoryEntry) domain.Context {
	c := domain.Context{Title: g.Work.Title, Edition: g.Work.Edition, Position: position, PackMiss: true}
	c.Index = []domain.EpisodeIndex{{Chapter: job.Chapter, Episode: &g.Chapter.Episode, Title: g.Chapter.Title}}
	passages := make([]domain.Card, 0, len(g.Blocks))
	for _, b := range g.Blocks {
		passages = append(passages, domain.Card{ID: fmt.Sprintf("%s/%d/%s/evidence/%s", job.Work, job.Version, job.Chapter, b.Key),
			Kind: "evidence", Title: g.Chapter.Title, Text: b.Text, Href: g.Chapter.Href + "#" + b.Key, Source: c.Edition})
	}
	domain.AddGuidePassages(&c, history, job.Question, passages)
	domain.AddGuideIntroduction(&c, domain.Card{ID: fmt.Sprintf("%s/%d/%s/intro", job.Work, job.Version, job.Chapter),
		Kind: "evidence", Title: g.Chapter.Title + " · 本集简介", Text: g.Chapter.Intro, Href: g.Chapter.Href, Source: c.Edition})
	return c
}
