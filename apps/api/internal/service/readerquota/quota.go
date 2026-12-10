package readerquota

import (
	"context"
	"errors"
	"os"
	"time"

	q "anime-agent/api/internal/repository/queries/reader"
	account "anime-agent/api/internal/service/reader"
	"github.com/jackc/pgx/v5"
)

var ErrExhausted = errors.New("reader daily AI turn quota exhausted")
var ErrCreditsExhausted = errors.New("reader has insufficient credits")

// CreditPeriod serializes admission across the reader's sessions and branches.
// The caller stores the returned period on the pending job in this transaction.
func CreditPeriod(ctx context.Context, tx pgx.Tx, reader string) (time.Time, error) {
	var period time.Time
	if _, err := tx.Exec(ctx, q.LockReader, reader); err != nil {
		return period, err
	}
	var err error
	if chain := account.GlobalChain(ctx); chain != 0 {
		if err := account.SetPayPalSandbox(ctx, tx); err != nil {
			return period, err
		}
		err = tx.QueryRow(ctx, q.GlobalReaderCreditPeriod, reader, chain).Scan(&period)
	} else {
		err = tx.QueryRow(ctx, q.ReaderCreditPeriod, reader).Scan(&period)
	}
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
	var err error
	if chain := account.GlobalChain(ctx); chain != 0 {
		if err := account.SetPayPalSandbox(ctx, tx); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, q.GlobalReaderAIQuota, reader, chain).Scan(&limit)
	} else {
		err = tx.QueryRow(ctx, q.ReaderAIQuota, reader).Scan(&limit)
	}
	if err != nil {
		return err
	}
	result, err := tx.Exec(ctx, q.UseReaderAITurn, reader, limit)
	if err == nil && result.RowsAffected() == 0 {
		return ErrExhausted
	}
	return err
}
