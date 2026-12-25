package storysession

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/exploration"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Scope struct{ Reader, Work, Session string }
type Branch struct {
	pk             int64
	ID             string  `json:"id"`
	Version        int64   `json:"version"`
	Revision       int64   `json:"revision"`
	ParentID       *string `json:"parentId,omitempty"`
	ParentRevision *int64  `json:"parentRevision,omitempty"`
}
type View struct {
	Branch Branch `json:"branch"`
	State  State  `json:"state"`
}
type Request struct {
	ID               string `json:"id"`
	ExpectedRevision *int64 `json:"expectedRevision"`
	Question         string `json:"question"`
	SourceTurnID     string `json:"sourceTurnId"`
}
type Turn struct {
	MemoryRequest *MemoryRequest `json:"memoryRequest,omitempty"`
	BranchID      string         `json:"branchId"`
	ID            string         `json:"id"`
	Revision      int64          `json:"revision"`
	Question      string         `json:"question"`
	Scene         string         `json:"scene"`
	Finalization  Finalization   `json:"finalization"`
	SourceTurnID  string         `json:"sourceTurnId"`
}
type Result struct {
	View
	Turn Turn `json:"turn"`
}
type SceneInput struct {
	PreviousUnderstanding   *Understanding     `json:"previousUnderstanding,omitempty"`
	UnderstandingAncestorID string             `json:"understandingAncestorId,omitempty"`
	TurnID                  string             `json:"turnId"`
	Work                    string             `json:"work"`
	Version                 int64              `json:"version"`
	SessionID               string             `json:"sessionId"`
	BranchID                string             `json:"branchId"`
	Revision                int64              `json:"revision"`
	Question                string             `json:"question"`
	State                   State              `json:"state"`
	Cards                   []exploration.Card `json:"cards"`
	CastNames               []string           `json:"castNames,omitempty"`
}
type Scene struct {
	Understanding     *Understanding `json:"understanding,omitempty"`
	Scene             string         `json:"scene"`
	FactReviewed      bool           `json:"factReviewed"`
	NarrativeReviewed bool           `json:"narrativeReviewed"`
	Finalization      Finalization   `json:"finalization"`
}
type Generator func(context.Context, SceneInput) (Scene, error)
type queryRow interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func get(ctx context.Context, db queryRow, scope Scope, id string, lock bool) (view View, err error) {
	name := "Branch"
	if lock {
		name = "Lock"
	}
	b := &view.Branch
	err = db.QueryRow(ctx, q.StoryBranches[name], scope.Reader, scope.Work, scope.Session, id).Scan(&b.pk, &b.ID, &b.Version, &b.Revision, &b.ParentID, &b.ParentRevision, &view.State)
	return
}
func Get(ctx context.Context, db *pgxpool.Pool, scope Scope, id string) (View, error) {
	return get(ctx, db, scope, id, false)
}
func List(ctx context.Context, db *pgxpool.Pool, scope Scope) ([]Branch, error) {
	rows, err := db.Query(ctx, q.StoryBranches["List"], scope.Reader, scope.Work, scope.Session)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Branch{}
	for rows.Next() {
		var b Branch
		if err := rows.Scan(&b.ID, &b.Version, &b.Revision, &b.ParentID, &b.ParentRevision); err != nil {
			return nil, err
		}
		list = append(list, b)
	}
	return list, rows.Err()
}
func Create(ctx context.Context, db *pgxpool.Pool, scope Scope, id string, parent *string, at *int64) (view View, err error) {
	if (parent == nil) != (at == nil) || parent != nil && (*parent == id || *at < 0) {
		return view, ErrInvalid
	}
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		// An acknowledged create can be retried after the published edition changes.
		saved, e := get(ctx, tx, scope, id, false)
		if e == nil {
			if !reflect.DeepEqual(parent, saved.Branch.ParentID) || !reflect.DeepEqual(at, saved.Branch.ParentRevision) {
				return ErrConflict
			}
			view = saved
			return nil
		}
		if !errors.Is(e, pgx.ErrNoRows) {
			return e
		}
		state := Empty()
		var version int64
		if parent == nil {
			if e = tx.QueryRow(ctx, q.StoryBranches["CreateRootScope"], scope.Reader, scope.Work, scope.Session).Scan(&version); e != nil {
				return e
			}
		} else {
			origin, e := get(ctx, tx, scope, *parent, false)
			if e != nil {
				return e
			}
			if *at > origin.Branch.Revision {
				return ErrConflict
			}
			if e = tx.QueryRow(ctx, q.StoryBranches["Restore"], origin.Branch.pk, *at).Scan(&state); e != nil {
				return e
			}
			version = origin.Branch.Version
		}
		if _, e = tx.Exec(ctx, q.StoryBranches["Create"], scope.Reader, scope.Work, scope.Session, id, version, parent, at, state); e != nil {
			return e
		}
		view, e = get(ctx, tx, scope, id, false)
		if e != nil {
			return e
		}
		if !reflect.DeepEqual(view.Branch.ParentID, parent) || !reflect.DeepEqual(view.Branch.ParentRevision, at) {
			return ErrConflict
		}
		return nil
	})
	return
}
func replay(ctx context.Context, db queryRow, v View, in Request) (*Result, error) {
	result := Result{View: v}
	t := &result.Turn
	t.BranchID = v.Branch.ID
	err := db.QueryRow(ctx, q.StoryBranches["Replay"], v.Branch.pk, in.ID).Scan(&t.ID, &t.Revision, &t.Question, &t.Scene, &t.Finalization, &t.SourceTurnID, &result.State, &t.MemoryRequest)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if t.MemoryRequest != nil || t.Question != in.Question || t.SourceTurnID != in.SourceTurnID || t.Revision-1 != *in.ExpectedRevision {
		return nil, ErrConflict
	}
	result.Branch.Revision = t.Revision
	return &result, nil
}
func inputID(scope Scope, b Branch, r Request) string {
	raw, _ := json.Marshal([]any{scope.Reader, scope.Work, scope.Session, b.ID, b.Version, b.Revision, r.ID, r.Question, r.SourceTurnID})
	sum := sha256.Sum256(raw)
	sum[6] = sum[6]&15 | 0x50
	sum[8] = sum[8]&63 | 0x80
	h := hex.EncodeToString(sum[:16])
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

// Finalize commits a scene and all its derived state atomically. The model runs
// outside the lock. Competing drafts are checked against the immutable input
// revision, and exact replays return the original snapshot.
func Finalize(ctx context.Context, db *pgxpool.Pool, scope Scope, id string, in Request, generate Generator) (Result, error) {
	return finalize(ctx, db, scope, id, in, generate, nil)
}

func finalize(ctx context.Context, db *pgxpool.Pool, scope Scope, id string, in Request, generate Generator, attempt *int) (Result, error) {
	if in.ExpectedRevision == nil || *in.ExpectedRevision < 0 || !word(in.Question, 1500) {
		return Result{}, ErrInvalid
	}
	v, err := get(ctx, db, scope, id, false)
	if err != nil {
		return Result{}, err
	}
	if prev, e := replay(ctx, db, v, in); e != nil || prev != nil {
		if prev != nil {
			return *prev, nil
		}
		return Result{}, e
	}
	if v.Branch.Revision != *in.ExpectedRevision {
		return Result{}, ErrConflict
	}
	var sourceRun string
	var receipts []exploration.Card
	err = db.QueryRow(ctx, q.StoryBranches["Source"], scope.Reader, scope.Work, scope.Session, v.Branch.Version, in.SourceTurnID).Scan(&sourceRun, &receipts)
	if err != nil {
		return Result{}, err
	}
	cards := localCards(receipts, scope.Work, v.Branch.Version)
	if len(cards) == 0 {
		return Result{}, invalid("no scoped work evidence")
	}
	modelInput := SceneInput{TurnID: inputID(scope, v.Branch, in), Work: scope.Work, Version: v.Branch.Version, SessionID: scope.Session,
		BranchID: id, Revision: v.Branch.Revision, Question: in.Question, State: v.State, Cards: cards, CastNames: Cast(v.State, cards),
		PreviousUnderstanding: v.State.Understanding}
	modelInput.State.Understanding = nil
	modelInput.State.Memories = recallForScene(v.State.Memories, in.Question)
	if previous := modelInput.PreviousUnderstanding; previous != nil && previous.BranchID != id {
		// Fork and rollback copy a checkpoint selected through the reader-scoped parent query.
		modelInput.UnderstandingAncestorID = previous.BranchID
	}
	draft, err := generate(ctx, modelInput)
	if err != nil {
		return Result{}, err
	}
	if !draft.FactReviewed || !draft.NarrativeReviewed {
		return Result{}, invalid("scene review failed")
	}
	next, err := Reduce(v.State, in.ID, v.Branch.Revision+1, in.Question, draft.Scene, cards, draft.Finalization)
	if err != nil {
		return Result{}, err
	}
	if err := validateUnderstanding(modelInput, draft.Understanding); err != nil {
		return Result{}, err
	}
	next.Understanding = draft.Understanding
	var out Result
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		current, e := get(ctx, tx, scope, id, true)
		if e != nil {
			return e
		}
		if previous, e := replay(ctx, tx, current, in); e != nil {
			return e
		} else if previous != nil {
			out = *previous
			return nil
		}
		if current.Branch.Revision != *in.ExpectedRevision {
			return ErrConflict
		}
		if attempt != nil {
			var locked int
			e = tx.QueryRow(ctx, q.StoryBranches["FenceJob"], current.Branch.pk, in.ID, *attempt).Scan(&locked)
			if errors.Is(e, pgx.ErrNoRows) {
				return errStaleJob
			}
			if e != nil {
				return e
			}
		}
		revision := current.Branch.Revision + 1
		if _, e = tx.Exec(ctx, q.StoryBranches["Append"], current.Branch.pk, in.ID, revision, in.Question, draft.Scene, draft.Finalization, sourceRun, next, nil); e != nil {
			return e
		}
		if _, e = tx.Exec(ctx, q.StoryBranches["Advance"], current.Branch.pk, next); e != nil {
			return e
		}
		current.State = next
		current.Branch.Revision = revision
		out = Result{View: current, Turn: Turn{BranchID: id, ID: in.ID, Revision: revision, Question: in.Question, Scene: draft.Scene, Finalization: draft.Finalization, SourceTurnID: in.SourceTurnID}}
		return nil
	})
	return out, err
}

// Older checkpoints and generators may omit the projection until a branch establishes one.
func validateUnderstanding(in SceneInput, candidate *Understanding) error {
	previous := in.PreviousUnderstanding
	if candidate == nil && previous == nil {
		return nil
	}
	if candidate == nil || candidate.SchemaVersion != 1 || candidate.WorkVersion != fmt.Sprintf("%s/%d", in.Work, in.Version) ||
		candidate.BranchID != in.BranchID || candidate.BranchRevision != in.Revision || candidate.Findings == nil || candidate.Changes == nil {
		return invalid("understanding scope mismatch")
	}
	hash, err := hex.DecodeString(candidate.SnapshotID)
	if err != nil || len(hash) != sha256.Size {
		return invalid("invalid understanding digest")
	}
	if previous == nil {
		if candidate.Revision != 1 || candidate.ParentSnapshotID != nil {
			return invalid("unexpected understanding predecessor")
		}
	} else if candidate.ParentSnapshotID == nil || *candidate.ParentSnapshotID != previous.SnapshotID || candidate.Revision != previous.Revision+1 {
		return invalid("understanding predecessor mismatch")
	}
	return nil
}

func History(ctx context.Context, db *pgxpool.Pool, scope Scope, id string) ([]Turn, error) {
	v, err := Get(ctx, db, scope, id)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, q.StoryBranches["History"], v.Branch.pk, nil, nil)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	turns := []Turn{}
	for rows.Next() {
		var t Turn
		if err := rows.Scan(&t.BranchID, &t.ID, &t.Revision, &t.Question, &t.Scene, &t.Finalization, &t.SourceTurnID, &t.MemoryRequest); err != nil {
			return nil, err
		}
		turns = append(turns, t)
	}
	return turns, rows.Err()
}

type Difference struct {
	Path   []string `json:"path"`
	Before any      `json:"before"`
	After  any      `json:"after"`
}
type Comparison struct {
	Left        Branch       `json:"left"`
	Right       Branch       `json:"right"`
	Differences []Difference `json:"differences"`
}

func Compare(ctx context.Context, db *pgxpool.Pool, scope Scope, left, right string) (Comparison, error) {
	out := Comparison{Differences: []Difference{}}
	err := pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		l, e := get(ctx, tx, scope, left, false)
		if e != nil {
			return e
		}
		r, e := get(ctx, tx, scope, right, false)
		if e != nil {
			return e
		}
		if l.Branch.Version != r.Branch.Version {
			return ErrConflict
		}
		out.Left = l.Branch
		out.Right = r.Branch
		// Compare the story itself. Snapshot identity and provenance have their own revision chain.
		l.State.Understanding, r.State.Understanding = nil, nil
		a, _ := json.Marshal(l.State)
		b, _ := json.Marshal(r.State)
		var x, y any
		if e = json.Unmarshal(a, &x); e != nil {
			return e
		}
		if e = json.Unmarshal(b, &y); e != nil {
			return e
		}
		diff(nil, x, y, &out.Differences)
		return nil
	})
	return out, err
}
func diff(path []string, a, b any, out *[]Difference) {
	if reflect.DeepEqual(a, b) {
		return
	}
	x, ok1 := a.(map[string]any)
	y, ok2 := b.(map[string]any)
	if ok1 && ok2 {
		keys := make([]string, 0, len(x)+len(y))
		for k := range x {
			keys = append(keys, k)
		}
		for k := range y {
			if _, ok := x[k]; !ok {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			diff(append(path[:len(path):len(path)], k), x[k], y[k], out)
		}
		return
	}
	*out = append(*out, Difference{Path: path, Before: a, After: b})
}

func localCards(receipts []exploration.Card, work string, version int64) []exploration.Card {
	prefix := fmt.Sprintf("%s/%d/", work, version)
	cards := []exploration.Card{}
	for _, c := range receipts {
		if c.Kind != "web" && strings.HasPrefix(c.ID, prefix) && word(c.Text, 12000) && word(c.Source, 2000) {
			cards = append(cards, c)
		}
	}
	return cards
}
