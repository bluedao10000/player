package story

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	q "folio.local/apps/api/content/internal/repository/queries/story"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func lock(ctx context.Context, tx pgx.Tx, a Assertion) error {
	_, err := tx.Exec(ctx, q.SQL["Lock"], a.Version, a.Key)
	return err
}

func checkParent(ctx context.Context, tx pgx.Tx, a Assertion) error {
	var id int64
	var domain, subject, predicate, object string
	err := tx.QueryRow(ctx, q.SQL["Head"], a.Version, a.Key).Scan(&id, &domain, &subject, &predicate, &object)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if id != a.Supersedes {
		return fmt.Errorf("assertion %s has published revision %d; provide its id in supersedes", a.Key, id)
	}
	if id != 0 && (a.Domain != domain || a.Subject != subject || a.Predicate != predicate || a.Object != object) {
		return errors.New("a revision cannot change the identity or direction of its assertion")
	}
	return nil
}

// Propose binds a candidate to exact source bytes. The actor is provided by trusted
// operator infrastructure, never by the candidate payload or a reader request.
func Propose(ctx context.Context, db *pgxpool.Pool, a Assertion, actor string) (int64, error) {
	actor = strings.TrimSpace(actor)
	if actor == "" {
		return 0, errors.New("proposer is required")
	}
	if err := a.validate(); err != nil {
		return 0, err
	}
	raw, err := json.Marshal(a)
	if err != nil {
		return 0, err
	}
	sum := sha256.Sum256(raw)
	fingerprint := hex.EncodeToString(sum[:])
	var id int64
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if err := lock(ctx, tx, a); err != nil {
			return err
		}
		var rejected bool
		err := tx.QueryRow(ctx, q.SQL["Existing"], a.Version, a.Key, fingerprint).Scan(&id, &rejected)
		if err == nil {
			if rejected {
				return errors.New("identical candidate was rejected; revise the claim or evidence")
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err := checkParent(ctx, tx, a); err != nil {
			return err
		}
		var pending bool
		if err := tx.QueryRow(ctx, q.SQL["HasProposed"], a.Version, a.Key).Scan(&pending); err != nil {
			return err
		}
		if pending {
			return errors.New("conflicting candidate for this stable key; review or reject it first")
		}
		if err := validateEdition(ctx, tx, a); err != nil {
			return err
		}
		provenance, err := json.Marshal(a.Provenance)
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, q.SQL["Propose"], a.Version, a.Key, a.Domain, a.Subject, a.Predicate, a.Object, a.Text, a.AssertionType, a.Confidence, a.StoryFrom, a.StoryTo, a.NarrativeOrder, a.ReleaseOrder, provenance, fingerprint, a.Supersedes, actor).Scan(&id)
		if err != nil {
			return err
		}
		cite := func(role, person string, i int, r Ref) error {
			var knownFrom *int
			if n, ok := a.AwarenessStoryFrom[person]; role == "awareness" && ok {
				knownFrom = &n
			}
			_, err := tx.Exec(ctx, q.SQL["Cite"], id, role, person, i, r.Chapter, r.Key, r.Digest, knownFrom)
			return err
		}
		for i, r := range a.Evidence {
			if err := cite("evidence", "", i, r); err != nil {
				return err
			}
		}
		if err := cite("reveal", "", 0, a.Reveal); err != nil {
			return err
		}
		for person, r := range a.Awareness {
			if err := cite("awareness", person, 0, r); err != nil {
				return err
			}
		}
		for i, l := range a.Links {
			if _, err := tx.Exec(ctx, q.SQL["AddLink"], a.Version, a.Key, id, l.Key, l.ID, l.Kind, i, slices.Index(a.Evidence, l.Evidence)); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return id, nil
}

// PublishedByID resolves the exact edition-bound endpoint only while it was the
// published head at the requested snapshot. Visibility of its citations and
// reveal/knowledge positions is the reader's responsibility.
func PublishedByID(ctx context.Context, tx pgx.Tx, version, id int64, snapshot string) (Assertion, error) {
	var a Assertion
	var raw []byte
	if err := tx.QueryRow(ctx, q.SQL["PublishedByID"], version, id, snapshot).Scan(&raw); err != nil {
		return a, err
	}
	err := json.Unmarshal(raw, &a)
	return a, err
}

type revision struct {
	Assertion
	proposer, reviewer, reason string
	published, rejected        bool
}

func getRevision(ctx context.Context, tx pgx.Tx, id int64) (revision, error) {
	var r revision
	var raw []byte
	if err := tx.QueryRow(ctx, q.SQL["Revision"], id).Scan(&raw, &r.proposer, &r.reviewer, &r.reason, &r.published, &r.rejected); err != nil {
		return r, err
	}
	err := json.Unmarshal(raw, &r.Assertion)
	return r, err
}

// Verify records an independent editorial judgment that the specified passages
// support the exact claim and the proposed classification.
func Verify(ctx context.Context, db *pgxpool.Pool, id int64, reviewer, reason string) error {
	return transition(ctx, db, id, "Verify", reviewer, reason)
}
func Publish(ctx context.Context, db *pgxpool.Pool, id int64, actor string) error {
	return transition(ctx, db, id, "Publish", actor, "")
}
func Reject(ctx context.Context, db *pgxpool.Pool, id int64, actor, reason string) error {
	return transition(ctx, db, id, "Reject", actor, reason)
}
func transition(ctx context.Context, db *pgxpool.Pool, id int64, step, actor, reason string) error {
	actor, reason = strings.TrimSpace(actor), strings.TrimSpace(reason)
	if id <= 0 || actor == "" || (step != "Publish" && reason == "") {
		return errors.New("id, operator and review reason are required")
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		r, err := getRevision(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := lock(ctx, tx, r.Assertion); err != nil {
			return err
		}
		// Re-read state after waiting on another writer to the same stable key.
		r, err = getRevision(ctx, tx, id)
		if err != nil {
			return err
		}
		if r.rejected {
			return errors.New("candidate is rejected")
		}
		if step == "Reject" {
			if r.published {
				return errors.New("published revision is immutable")
			}
			_, err = tx.Exec(ctx, q.SQL[step], id, actor, reason)
			return err
		}
		if r.AssertionType != "fact" && r.AssertionType != "interpretation" {
			return errors.New("only facts and explicitly labeled interpretations are eligible for publication")
		}
		if step == "Verify" {
			if r.proposer == actor {
				return errors.New("independent reviewer is required")
			}
			if r.reviewer != "" {
				if actor == r.reviewer && reason == r.reason {
					return nil
				}
				return errors.New("revision already reviewed; review record is immutable")
			}
		} else {
			if r.published {
				return nil
			}
			if r.reviewer == "" {
				return errors.New("verify before publication")
			}
		}
		if err := checkParent(ctx, tx, r.Assertion); err != nil {
			return err
		}
		if err := validateEdition(ctx, tx, r.Assertion); err != nil {
			return err
		}
		if step == "Verify" {
			_, err = tx.Exec(ctx, q.SQL[step], id, actor, reason)
		} else {
			_, err = tx.Exec(ctx, q.SQL[step], id, actor)
		}
		return err
	})
}

// Published returns the latest approved revision visible in a particular turn's
// PostgreSQL snapshot. Empty snapshot selects the current head for direct lookups.
// Callers must independently bind the version and verify every ref in reader scope.
func Published(ctx context.Context, tx pgx.Tx, version int64, domains []string, snapshot string) ([]Assertion, error) {
	return published(ctx, tx, version, domains, snapshot, false)
}

// PublishedLinked limits visible assertion heads to revisions with authored outgoing links.
func PublishedLinked(ctx context.Context, tx pgx.Tx, version int64, domains []string, snapshot string) ([]Assertion, error) {
	return published(ctx, tx, version, domains, snapshot, true)
}

func published(ctx context.Context, tx pgx.Tx, version int64, domains []string, snapshot string, linkedOnly bool) ([]Assertion, error) {
	rows, err := tx.Query(ctx, q.SQL["Published"], version, domains, snapshot, linkedOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var matches []Assertion
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var a Assertion
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, err
		}
		matches = append(matches, a)
	}
	return matches, rows.Err()
}
