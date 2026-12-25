package companion

import (
	"context"
	"fmt"

	q "folio.local/apps/api/internal/repository/queries/knowledge"
	"github.com/jackc/pgx/v5/pgxpool"
)

func RecordSceneGap(ctx context.Context, db *pgxpool.Pool, version int64, target string) error {
	_, err := db.Exec(ctx, q.CompanionMediaObserveGap, version, "scene", target)
	if err != nil {
		return fmt.Errorf("record exact scene gap: %w", err)
	}
	return nil
}
