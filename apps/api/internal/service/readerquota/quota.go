package readerquota

import (
	"context"
	"errors"
	"os"

	q "anime-agent/api/internal/repository/queries/reader"
	"github.com/jackc/pgx/v5"
)

var ErrExhausted = errors.New("reader daily AI turn quota exhausted")

// Reserve runs in the same transaction as accepting a new request. The caller
// checks its existing request identity first, so retries use the same turn.
func Reserve(ctx context.Context, tx pgx.Tx, reader string) error {
	if os.Getenv("FOLIO_READER_AI_QUOTA") != "enabled" {
		return nil
	}
	var limit int
	if err := tx.QueryRow(ctx, q.ReaderAIQuota, reader).Scan(&limit); err != nil {
		return err
	}
	result, err := tx.Exec(ctx, q.UseReaderAITurn, reader, limit)
	if err == nil && result.RowsAffected() == 0 {
		return ErrExhausted
	}
	return err
}
