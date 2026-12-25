package readerquota

import (
	"context"
	"errors"
	"os"
	"strconv"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"github.com/jackc/pgx/v5"
)

var (
	ErrGuestExhausted = errors.New("guest trial exhausted")
	ErrGuestIP        = errors.New("guest IP quota exhausted")
	ErrGuestBudget    = errors.New("guest daily budget exhausted")
)

func guestLimit(name string, fallback int) int {
	n, err := strconv.Atoi(os.Getenv("FOLIO_GUEST_" + name))
	if err != nil || n < 0 {
		return fallback
	}
	return n
}

func GuestTrialTurns() int { return guestLimit("AI_TRIAL_TURNS", 10) }

func checkGuestIP(ctx context.Context, tx pgx.Tx, ip []byte, query string, limit int) error {
	if _, err := tx.Exec(ctx, q.LockGuestIP, ip); err != nil {
		return err
	}
	var used int
	if err := tx.QueryRow(ctx, query, ip).Scan(&used); err != nil {
		return err
	}
	if used >= limit {
		return ErrGuestIP
	}
	return nil
}

func CheckGuestSession(ctx context.Context, tx pgx.Tx, ip []byte) error {
	return checkGuestIP(ctx, tx, ip, q.GuestSessionsUsed, guestLimit("HOURLY_SESSIONS_PER_IP", 3))
}

// The caller locks the identity before the session and checks replay first.
func CheckGuestTurn(ctx context.Context, tx pgx.Tx, reader string) error {
	var used int
	if err := tx.QueryRow(ctx, q.GuestTurnsUsed, reader).Scan(&used); err != nil {
		return err
	}
	if used >= GuestTrialTurns() {
		return ErrGuestExhausted
	}
	return nil
}

func ReserveGuestTurn(ctx context.Context, tx pgx.Tx, reader string, ip []byte, run *string) error {
	if err := checkGuestIP(ctx, tx, ip, q.GuestIPTurnsUsed, guestLimit("DAILY_TURNS_PER_IP", 30)); err != nil {
		return err
	}
	budget := guestLimit("AI_DAILY_BUDGET", 400)
	for {
		var candidate, reserved bool
		if err := tx.QueryRow(ctx, q.ReserveGuestTurn, reader, ip, budget, run).Scan(&candidate, &reserved); err != nil {
			return err
		}
		if reserved {
			return nil
		}
		if !candidate {
			return ErrGuestBudget
		}
		// A concurrent commit won this slot. Retry with a fresh snapshot.
	}
}
