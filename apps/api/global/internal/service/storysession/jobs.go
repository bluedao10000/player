package storysession

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"folio.local/apps/api/global/internal/agentclient"
	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/readerquota"
)

var ErrNotEnabled = errors.New("new scene generation is disabled")
var ErrUnavailable = errors.New("scene generator temporarily unavailable")
var ErrPending = errors.New("scene generation pending")
var ErrDeadline = errors.New("scene generator stage deadline exceeded")
var errStaleJob = errors.New("scene job lease was superseded")

type BusyError struct{ Delay int }

func (*BusyError) Error() string { return "scene generator busy" }

type AuthError struct {
	Lane   agentclient.Lane
	Status int
}

func (e *AuthError) Error() string {
	return fmt.Sprintf("agent %s scene authentication denied: HTTP %d", e.Lane, e.Status)
}

// Diagnostic is private to the requesting reader. It is retained even when
// no scene or state transition was accepted.
type Diagnostic struct {
	Stage  string   `json:"stage"`
	Issues []string `json:"issues"`
}

func (d *Diagnostic) Error() string { return d.Stage + ": " + strings.Join(d.Issues, "; ") }
func (d *Diagnostic) Unwrap() error { return ErrInvalid }
func NewDiagnostic(stage string, issues []string) *Diagnostic {
	return newDiagnostic(stage, issues, nil)
}

// RedactedDiagnostic bounds private upstream diagnostics after removing credentials.
func RedactedDiagnostic(stage string, issues []string, redact func(string) string) *Diagnostic {
	return newDiagnostic(redact(stage), issues, redact)
}

func newDiagnostic(stage string, issues []string, redact func(string) string) *Diagnostic {
	truncate := func(s string, n int) string { v := []rune(strings.TrimSpace(s)); return string(v[:min(n, len(v))]) }
	result := &Diagnostic{Stage: truncate(stage, 96), Issues: []string{}}
	for _, s := range issues {
		if len(result.Issues) >= 16 {
			break
		}
		if redact != nil {
			s = redact(s)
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
				if diagnostic != nil && diagnostic.Stage == "agent_auth" {
					return ErrUnavailable
				}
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
	_, e := finalize(run, db, scope, id, in, generate, &attempt)
	cancel()
	if errors.Is(e, errStaleJob) {
		return true, nil
	}
	outcome := settleJob(e, failures, ctx.Err() != nil)
	// Complete even if the model attachment or shutdown context expired.
	finish, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	tag, err := db.Exec(finish, q.StoryBranches["FinishJob"], pk, in.ID, attempt, outcome.status,
		outcome.code, outcome.failures, outcome.diagnostic, outcome.delay)
	if err == nil && tag.RowsAffected() == 1 && outcome.operatorError != nil {
		return true, outcome.operatorError
	}
	return true, err
}

type jobOutcome struct {
	status          string
	code            *string
	failures, delay int
	diagnostic      *Diagnostic
	operatorError   error
}

func settleJob(err error, failures int, shutdown bool) jobOutcome {
	out := jobOutcome{status: "done", failures: failures}
	if err == nil {
		return out
	}
	var busy *BusyError
	var auth *AuthError
	reason := "unavailable"
	out.status = "failed"
	switch {
	case errors.As(err, &auth):
		out.diagnostic = NewDiagnostic("agent_auth", []string{"Scene model service authentication failed"})
		out.operatorError = auth
	case errors.Is(err, ErrConflict):
		reason = "conflict"
	case errors.Is(err, ErrInvalid), errors.Is(err, pgx.ErrNoRows):
		reason = "invalid"
		if !errors.As(err, &out.diagnostic) {
			out.diagnostic = NewDiagnostic("finalize", []string{err.Error()})
		}
	case errors.As(err, &busy):
		out.status, out.delay = "queued", min(300, max(2, busy.Delay))
	case errors.Is(err, ErrPending), shutdown && (errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)):
		out.status, out.delay = "queued", 2
	default:
		// An interrupted response can be reattached using the same durable turn.
		out.failures++
		if out.failures < 4 {
			out.status, out.delay = "queued", 2
			if errors.Is(err, ErrDeadline) || errors.Is(err, context.DeadlineExceeded) {
				out.delay = 15 << (out.failures - 1)
			}
		}
	}
	if out.status == "failed" {
		out.code = &reason
		if reason == "unavailable" && out.diagnostic == nil {
			out.diagnostic = NewDiagnostic("generation", []string{"Scene model service was unavailable after repeated attempts"})
		}
	}
	return out
}
