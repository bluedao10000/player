package payment

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	q "anime-agent/api/internal/repository/queries/billing"
	reader "anime-agent/api/internal/repository/queries/reader"
)

const Review Status = "review"

func (s *Engine) CheckNext(ctx context.Context) (bool, error) {
	if len(s.rpcs) == 0 {
		return false, nil
	}
	chains := make([]int64, 0, len(s.rpcs))
	for chain := range s.rpcs {
		chains = append(chains, chain)
	}

	var hash, order, lease, owner string
	var before Status
	var checks int
	var quote Quote
	err := s.db.QueryRow(ctx, q.Web3Lease, chains).Scan(&quote.Chain, &hash, &order, &lease, &before, &checks,
		&quote.Payer, &quote.Treasury, &quote.Amount, &quote.CreatedAt, &quote.ExpiresAt, &quote.Confirmations, &owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	ep := s.rpcs[quote.Chain]
	observe := func(endpoint string) (Observation, error) {
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		return Observe(ctx, endpoint, hash, quote)
	}
	result, rpcErr := observe(ep.primary)
	if rpcErr != nil && ep.fallback != "" {
		result, rpcErr = observe(ep.fallback)
	}
	if rpcErr != nil {
		result.Status = before
	}
	if checks >= 319 && (result.Status == Pending || result.Status == Confirming || result.Status == Reorganized) {
		result.Status = Review
	}
	backoff := float64(min(300, 15*(1<<min(checks, 5))))
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if result.Status == Verified {
			if _, err := tx.Exec(ctx, q.Web3LockOrder, order); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, q.Web3LockHash, fmt.Sprintf("%d:%s", quote.Chain, hash)); err != nil {
				return err
			}
			var already bool
			if err := tx.QueryRow(ctx, q.Web3AlreadyVerified, order, quote.Chain, hash).Scan(&already); err != nil {
				return err
			}
			if already {
				result.Status = Review
			}
		}
		raw, err := json.Marshal(result)
		if err != nil {
			return err
		}
		if rpcErr != nil {
			// Keep the last real observation when an endpoint is temporarily unreachable.
			raw = nil
		}
		tag, err := tx.Exec(ctx, q.Web3SaveObservation, order, quote.Chain, hash, lease, result.Status, raw, backoff)
		if err != nil || tag.RowsAffected() == 0 || before == result.Status {
			return err
		}
		if result.Status == Verified {
			if _, err := tx.Exec(ctx, reader.LockReader, owner); err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, q.Web3Grant, order, owner, quote.Chain, hash)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return errors.New("verified order grant was not created")
			}
		}
		if raw == nil {
			raw = json.RawMessage("{}")
		}
		_, err = tx.Exec(ctx, q.Web3Event, order, quote.Chain, hash, result.Status, raw)
		return err
	})
	return true, errors.Join(err, rpcErr)
}

// Run polls leased submissions independently of whether new quotes are enabled.
func (s *Engine) Run(ctx context.Context, onError func(error)) {
	if len(s.rpcs) == 0 {
		return
	}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		for ctx.Err() == nil {
			worked, err := s.CheckNext(ctx)
			if err != nil && ctx.Err() == nil {
				onError(err)
			}
			if err != nil || !worked {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
