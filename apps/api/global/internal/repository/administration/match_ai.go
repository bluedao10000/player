package administration

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"

	"folio.local/apps/api/global/internal/repository/database"
	queries "folio.local/apps/api/global/internal/repository/queries/administration"
)

func Assessments(ctx context.Context, db *pgxpool.Pool, id string) ([]byte, error) {
	return database.ReadJSON(ctx, db, queries.Assessments, id)
}
