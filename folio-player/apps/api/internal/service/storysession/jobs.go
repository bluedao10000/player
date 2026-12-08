package storysession

import (
	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/readerquota"
	"context"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"strings"
	"time"
)

var ErrNotEnabled = errors.New("new scene generation is disabled")
var ErrUnavailable = errors.New("scene generator temporarily unavailable")
var ErrPending = errors.New("scene generation pending")

// Diagnostic is private to the requesting reader. It is retained even when
// no scene or state transition was accepted.
type Diagnostic struct {
	Stage  string   `json:"stage"`
	Issues []string `json:"issues"`
}

func (d *Diagnostic) Error() string { return d.Stage + ": " + strings.Join(d.Issues, "; ") }
func (d *Diagnostic) Unwrap() error { return ErrInvalid }
func NewDiagnostic(stage string, issues []string) *Diagnostic {
	truncate := func(s string, n int) string { v := []rune(strings.TrimSpace(s)); return string(v[:min(n, len(v))]) }
	result := &Diagnostic{Stage: truncate(stage, 96), Issues: []string{}}
	for _, s := range issues {
		if len(result.Issues) >= 16 {
			break
		}
		if msg := truncate(s, 512); msg != "" {
			result.Issues = append(result.Issues, msg)
		}
	}
	if result.Stage == "" {
		result.Stage = "finalize"
	}
	if len(result.Issues) == 0 {
		result.Issues = []string{"Scene did not pass validation"}
	}
	return result
}

// Enqueue is the reader-facing submission and poll operation. The branch lock
// covers request identity and one outstanding job, never model I/O.
func Enqueue(ctx context.Context, db *pgxpool.Pool, scope Scope, id string, in Request, allowNew bool) (out *Result, err error) {
	if in.ExpectedRevision == nil || *in.ExpectedRevision < 0 || !word(in.Question, 1500) {
		return nil, ErrInvalid
	}
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		v, e := get(ctx, tx, scope, id, true)
		if e != nil {
			return e
		}
		out, e = replay(ctx, tx, v, in)
		if out != nil || e != nil {
			return e
		}
		var expected int64
		var question, source, status, code string
		var diagnostic *Diagnostic
		e = tx.QueryRow(ctx, q.StoryBranches["Status"], v.Branch.pk, in.ID).Scan(&expected, &question, &source, &status, &code, &diagnostic)
		if e == nil {
			if expected != *in.ExpectedRevision || question != in.Question || source != in.SourceTurnID {
				return ErrConflict
			}
			switch code {
			case "conflict":
				return ErrConflict
			case "invalid":
				if diagnostic != nil {
					return diagnostic
				}
				return ErrInvalid
			case "unavailable":
				if diagnostic != nil {
					return diagnostic
				}
				return NewDiagnostic("generation", []string{"Scene model service was unavailable after repeated attempts"})
			}
			return nil
		}
		if !errors.Is(e, pgx.ErrNoRows) {
			return e
		}
		if !allowNew {
			return ErrNotEnabled
		}
		if v.Branch.Revision != *in.ExpectedRevision {
			return ErrConflict
		}
		var run string
		var cards []byte
		if e = tx.QueryRow(ctx, q.StoryBranches["Source"], scope.Reader, scope.Work, scope.Session, v.Branch.Version, in.SourceTurnID).Scan(&run, &cards); e != nil {
			return e
		}
		if e := readerquota.Reserve(ctx, tx, scope.Reader); e != nil {
			return e
		}
		creditPeriod, e := readerquota.CreditPeriod(ctx, tx, scope.Reader)
		if e != nil {
			return e
		}
		tag, e := tx.Exec(ctx, q.StoryBranches["Enqueue"], v.Branch.pk, in.ID, *in.ExpectedRevision, in.Question, in.SourceTurnID, creditPeriod)
		if e != nil {
			return e
		}
		if tag.RowsAffected() != 1 {
			return ErrConflict
		}
		return nil
	})
	return
}

// RunOne leases at most one pending request. If this process is lost, another
// instance can reclaim the job using the same durable model submission ID.
func RunOne(ctx context.Context, db *pgxpool.Pool, generate Generator) (bool, error) {
	var scope Scope
	var id string
	var pk, expected int64
	var in Request
	var attempt, failures int
	err := db.QueryRow(ctx, q.StoryBranches["ClaimJob"]).Scan(&scope.Reader, &scope.Work, &scope.Session, &id, &pk, &in.ID, &expected, &in.Question, &in.SourceTurnID, &attempt, &failures)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	in.ExpectedRevision = &expected
	run, cancel := context.WithTimeout(ctx, 8*time.Minute)
	_, e := Finalize(run, db, scope, id, in, generate)
	cancel()
	status := "done"
	var code *string
	var diagnostic *Diagnostic
	if e != nil {
		reason := "unavailable"
		switch {
		case errors.Is(e, ErrConflict):
			reason = "conflict"
		case errors.Is(e, ErrInvalid), errors.Is(e, pgx.ErrNoRows):
			reason = "invalid"
			if !errors.As(e, &diagnostic) {
				diagnostic = NewDiagnostic("finalize", []string{e.Error()})
			}
		case errors.Is(e, ErrPending):
			status = "queued"
		default:
			failures++
			if failures < 4 {
				status = "queued"
			}
		}
		if status != "queued" {
			if reason == "unavailable" {
				diagnostic = NewDiagnostic("generation", []string{"Scene model service was unavailable after repeated attempts"})
			}
			status = "failed"
			code = &reason
		}
	}
	// Complete even if the model attachment or shutdown context expired.
	finish, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	_, err = db.Exec(finish, q.StoryBranches["FinishJob"], pk, in.ID, attempt, status, code, failures, diagnostic)
	return true, err
}
