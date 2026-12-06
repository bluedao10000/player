package exploration

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	queries "anime-agent/api/internal/repository/queries/exploration"
)

type CardLink struct {
	Kind       string `json:"kind"`
	TargetID   string `json:"targetId"`
	EvidenceID string `json:"evidenceId"`
}

type Card struct {
	KnowledgeScope string     `json:"knowledgeScope,omitempty"`
	Links          []CardLink `json:"links,omitempty"`
	Perspective    string     `json:"perspective,omitempty"`
	Subject        string     `json:"subject,omitempty"`
	Object         string     `json:"object,omitempty"`

	Domain         string   `json:"domain,omitempty"`
	Predicate      string   `json:"predicate,omitempty"`
	AssertionType  string   `json:"assertionType,omitempty"`
	EvidenceIDs    []string `json:"evidenceIds,omitempty"`
	Confidence     *float64 `json:"confidence,omitempty"`
	StoryFrom      *int     `json:"storyFrom,omitempty"`
	StoryTo        *int     `json:"storyTo,omitempty"`
	NarrativeOrder *int     `json:"narrativeOrder,omitempty"`
	ReleaseOrder   *int     `json:"releaseOrder,omitempty"`

	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Title       string `json:"title"`
	Text        string `json:"text"`
	Href        string `json:"href"`
	Source      string `json:"source"`
	Position    int    `json:"position,omitempty"`
	Image       string `json:"image,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	RetrievedAt string `json:"retrievedAt,omitempty"`
}

// ResolveScope verifies that the chapter and scene belong to the published work.
// An omitted chapter uses the scene's chapter or the first published chapter.
// A published work with no chapters can be explored at work scope (empty chapter).
func ResolveScope(ctx context.Context, db *pgxpool.Pool, work, chapter, scene string) (string, error) {
	_, canonicalChapter, err := ResolveVersion(ctx, db, work, chapter, scene)
	return canonicalChapter, err
}

// ResolveVersion identifies the published release for a reader's position.
func ResolveVersion(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, work, chapter, scene string) (version int64, canonicalChapter string, err error) {
	err = db.QueryRow(ctx, queries.Scope, work, chapter, scene).Scan(&version, &canonicalChapter)
	return
}
