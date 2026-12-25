package exploration

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	queries "folio.local/apps/api/global/internal/repository/queries/exploration"
)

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
