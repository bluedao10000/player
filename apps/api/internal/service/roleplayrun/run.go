// Package roleplayrun owns the reservation lifecycle shared by both reader
// markets. Every operation uses the caller's pool or transaction. This package
// never selects a market or opens a database.
package roleplayrun

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"log"
	"time"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrInterrupted = errors.New("roleplay dispatch expired")
	ErrConflict    = errors.New("turn conflict")
)

// Find runs after locking the reader and session and checking saved replies.
// A matching in-flight retry waits for the existing owner without dispatching.
func Find(ctx context.Context, tx pgx.Tx, session []any, requestID string, identity ...any) (waitFor string, hash []byte, err error) {
	key, err := json.Marshal(identity)
	if err != nil {
		return "", nil, err
	}
	sum := sha256.Sum256(key)
	var id, request, status string
	var digest []byte
	err = tx.QueryRow(ctx, q.FindRoleplayRun, append(session, requestID)...).Scan(&id, &request, &digest, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", sum[:], nil
	}
	if err != nil {
		return "", nil, err
	}
	if request != requestID || !bytes.Equal(digest, sum[:]) {
		return "", nil, ErrConflict
	}
	if status != "running" {
		return "", nil, ErrInterrupted
	}
	return id, nil, nil
}

// Start persists the credit and optional daily reservations in the admission
// transaction. A nil period is reserved for domestic trial sessions.
func Start(ctx context.Context, tx pgx.Tx, session []any, requestID string, hash []byte, period *time.Time, daily bool) (string, error) {
	var id string
	args := append(session, requestID, hash, period, daily)
	err := tx.QueryRow(ctx, q.StartRoleplayRun, args...).Scan(&id)
	return id, err
}

// Fail is safe even if a commit acknowledgement was lost. No completed or
// expired run can return to a retryable state.
func Fail(db *pgxpool.Pool, id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := db.Exec(ctx, q.FailRoleplayRun, id); err != nil {
		log.Printf("roleplay reservation cleanup failed run=%s", id)
	}
}

// Finish atomically fences late workers, debits the ledger and writes the
// session only if its locked snapshot still matches the input to the model.
func Finish(ctx context.Context, tx pgx.Tx, session []any, id, scene string, revision int64, before []byte, next any) error {
	if _, err := tx.Exec(ctx, q.LockReader, session[0]); err != nil {
		return err
	}
	var currentScene string
	var currentRevision int64
	var state []byte
	if err := tx.QueryRow(ctx, q.LockRoleplaySession, session...).Scan(&currentScene, &currentRevision, &state); err != nil {
		return err
	}
	if currentScene != scene || currentRevision != revision || !bytes.Equal(state, before) {
		return ErrConflict
	}
	var completed bool
	if err := tx.QueryRow(ctx, q.CompleteRoleplayRun, id).Scan(&completed); err != nil {
		return err
	}
	if !completed {
		return ErrInterrupted
	}
	_, err := tx.Exec(ctx, q.SaveRoleplayTurn, append(session, next)...)
	return err
}

func Wait(ctx context.Context, db *pgxpool.Pool, id string) error {
	tick := time.NewTicker(75 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
		var status string
		if err := db.QueryRow(ctx, q.RoleplayRunStatus, id).Scan(&status); err != nil {
			return err
		}
		switch status {
		case "running":
			continue
		case "completed":
			return nil
		default:
			return ErrInterrupted
		}
	}
}

func Recover(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, q.RecoverRoleplayRuns)
	return err
}
