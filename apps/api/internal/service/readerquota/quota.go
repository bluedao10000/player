package readerquota

import (
	"context"
	"errors"
	"os"
	"time"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"github.com/jackc/pgx/v5"
)

var ErrExhausted = errors.New("reader daily AI turn quota exhausted")
var ErrCreditsExhausted = errors.New("reader has insufficient credits")

// CreditPeriod serializes admission across the reader's sessions.
// The caller stores the returned period on the pending job in this transaction.
func CreditPeriod(ctx context.Context, tx pgx.Tx, reader string) (time.Time, error) {
	var period time.Time
	if _, err := tx.Exec(ctx, q.LockReader, reader); err != nil {
		return period, err
	}
	err := tx.QueryRow(ctx, q.ReaderCreditPeriod, reader).Scan(&period)
	if errors.Is(err, pgx.ErrNoRows) {
		return period, ErrCreditsExhausted
	}
	return period, err
}

// Reserve runs in the same transaction as accepting a new request. The caller
// checks its existing request identity first, so retries use the same turn.
func Reserve(ctx context.Context, tx pgx.Tx, reader string) error {
	if os.Getenv("FOLIO_READER_AI_QUOTA") != "enabled" {
		return nil
	}
	var limit int
	err := tx.QueryRow(ctx, q.ReaderAIQuota, reader).Scan(&limit)
	if err != nil {
		return err
	}
	if limit <= 0 {
		return ErrExhausted
	}
	result, err := tx.Exec(ctx, q.UseReaderAITurn, reader, limit)
	if err == nil && result.RowsAffected() == 0 {
		return ErrExhausted
	}
	return err
}

// CheckRoleplayDay runs under LockReader. An enabled reservation contributes to
// ReaderAIQuota until completion atomically converts it into one used turn.
func CheckRoleplayDay(ctx context.Context, tx pgx.Tx, reader string) (bool, error) {
	if os.Getenv("FOLIO_READER_AI_QUOTA") != "enabled" {
		return false, nil
	}
	var limit int
	if err := tx.QueryRow(ctx, q.ReaderAIQuota, reader).Scan(&limit); err != nil {
		return false, err
	}
	var available bool
	if err := tx.QueryRow(ctx, q.RoleplayDayAvailable, reader, limit).Scan(&available); err != nil {
		return false, err
	}
	if !available {
		return false, ErrExhausted
	}
	return true, nil
}
