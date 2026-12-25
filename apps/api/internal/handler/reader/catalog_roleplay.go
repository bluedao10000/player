package reader

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content"
	"folio.local/apps/api/internal/config"
	"folio.local/apps/api/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5"
)

type sceneQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Only explicitly released domestic scenes can use the local catalog. A remote
// withdrawal, timeout or invalid remote configuration must never fall back.
func (p roleplayScope) readerPublication(ctx context.Context, db sceneQuerier) (roleplay.Publication, error) {
	if p.usesPublishedContent(ctx) {
		return p.publication(ctx)
	}
	if !config.RoleplayEpisodeEnabled(p.work, p.chapter) || !roleplay.ValidSlug(p.work) || !roleplay.ValidSlug(p.chapter) {
		return roleplay.Publication{}, roleplay.ErrPublicationUnavailable
	}
	for _, release := range strings.Fields(os.Getenv("ROLEPLAY_CATALOG_RELEASES")) {
		key, date, _ := strings.Cut(release, "@")
		id, ok := strings.CutPrefix(key, p.work+"/"+p.chapter+"/")
		if !ok || !roleplay.ValidSlug(id) {
			continue
		}
		at, err := time.Parse(time.RFC3339, date)
		if err != nil || at.IsZero() {
			continue
		}
		var raw []byte
		err = db.QueryRow(ctx, catalog.Scene, p.work, id).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			break
		}
		if err != nil {
			return roleplay.Publication{}, err
		}
		return p.catalogPublication(raw, id, at)
	}
	return roleplay.Publication{}, roleplay.ErrPublicationUnavailable
}

func (p roleplayScope) usesPublishedContent(ctx context.Context) bool {
	return content.ForRoute(ctx, content.Roleplay) != nil || os.Getenv("ROLEPLAY_CONTENT_API_URL") != "" || os.Getenv("CONTENT_API_URL") != "" ||
		(config.OpsChapterOrigin() != nil && strings.HasPrefix(p.chapter, "episode-"))
}

func (p roleplayScope) catalogPublication(raw []byte, id string, at time.Time) (roleplay.Publication, error) {
	var page struct {
		Work struct {
			Slug     string
			Revision int64
		}
		Chapter struct {
			Slug, Title string
			Episode     int
			State       string `json:"read_state"`
		}
	}
	if json.Unmarshal(raw, &page) != nil || page.Work.Slug != p.work || page.Work.Revision < 1 || page.Chapter.Slug != p.chapter || page.Chapter.State != "readable" {
		return roleplay.Publication{}, roleplay.ErrPublicationUnavailable
	}
	scene, err := publishedPreviewScene(raw, p.chapter, id)
	if err != nil {
		return roleplay.Publication{}, err
	}
	scene.Prompt = scene.CharacterName + "，那时你最在意什么？"
	pub := roleplay.Publication{Work: p.work, Chapter: p.chapter, Episode: page.Chapter.Episode, Title: page.Chapter.Title,
		Revision: page.Work.Revision, Regions: map[string]time.Time{"cn": at}, Scenes: []roleplay.Scene{scene}}
	// Editorial changes can replace a scene without advancing the work revision.
	content, err := json.Marshal(pub)
	if err != nil {
		return roleplay.Publication{}, err
	}
	sum := sha256.Sum256(content)
	pub.Revision = int64(binary.BigEndian.Uint64(sum[:])>>12) + 1
	return pub, p.checkPublication(pub)
}

// VerifyCatalogRelease uses the same scene validation and revision as roleplay status.
func VerifyCatalogRelease(work, chapter, id string, raw []byte, at time.Time) (int, int64, error) {
	pub, err := (roleplayScope{work: work, chapter: chapter}).catalogPublication(raw, id, at)
	return pub.Episode, pub.Revision, err
}
