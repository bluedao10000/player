package storysession

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/exploration"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type MemoryRequest struct {
	ID               string       `json:"id"`
	ExpectedRevision *int64       `json:"expectedRevision"`
	SourceTurnID     string       `json:"sourceTurnId"`
	OriginalText     string       `json:"originalText,omitempty"`
	SourceCardID     string       `json:"sourceCardId,omitempty"`
	AnchorBranchID   string       `json:"anchorBranchId,omitempty"`
	AnchorSceneID    string       `json:"anchorSceneId,omitempty"`
	Memory           MemoryChange `json:"memory"`
}

// EditMemory records the source text and operation in the same versioned log
// as creative turns. An anchor can be a user-authored agreement, a receipt the
// reader actually saw, or a scene in this branch's visible ancestry.
func EditMemory(ctx context.Context, db *pgxpool.Pool, scope Scope, id string, in MemoryRequest) (out Result, err error) {
	if in.ExpectedRevision == nil || *in.ExpectedRevision < 0 {
		return out, ErrInvalid
	}
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		v, e := get(ctx, tx, scope, id, true)
		if e != nil {
			return e
		}
		t := Turn{BranchID: id}
		e = tx.QueryRow(ctx, q.StoryBranches["Replay"], v.Branch.pk, in.ID).Scan(&t.ID, &t.Revision, &t.Question, &t.Scene, &t.Finalization, &t.SourceTurnID, &v.State, &t.MemoryRequest)
		if e == nil {
			if !reflect.DeepEqual(t.MemoryRequest, &in) {
				return ErrConflict
			}
			v.Branch.Revision = t.Revision
			out = Result{v, t}
			return nil
		}
		if !errors.Is(e, pgx.ErrNoRows) {
			return e
		}
		if *in.ExpectedRevision != v.Branch.Revision {
			return ErrConflict
		}
		var pending bool
		if e = tx.QueryRow(ctx, q.StoryBranches["Pending"], v.Branch.pk, in.ID).Scan(&pending); e != nil {
			return e
		}
		if pending {
			return ErrConflict
		}
		var sourceRun string
		var cards []exploration.Card
		if e = tx.QueryRow(ctx, q.StoryBranches["Source"], scope.Reader, scope.Work, scope.Session, v.Branch.Version, in.SourceTurnID).Scan(&sourceRun, &cards); e != nil {
			return e
		}
		var anchor string
		refs := []string{}
		switch {
		case in.Memory.Scope == "user":
			if !word(in.OriginalText, 1500) || in.SourceCardID != "" || in.AnchorBranchID != "" || in.AnchorSceneID != "" {
				return ErrInvalid
			}
			anchor = in.OriginalText
		case in.SourceCardID != "":
			if in.OriginalText != "" || in.AnchorBranchID != "" || in.AnchorSceneID != "" {
				return ErrInvalid
			}
			for _, c := range localCards(cards, scope.Work, v.Branch.Version) {
				if c.ID == in.SourceCardID && c.Kind != "web" {
					anchor = c.Text
					refs = []string{c.ID}
					break
				}
			}
			if anchor == "" {
				return ErrInvalid
			}
		case in.AnchorBranchID != "" && in.AnchorSceneID != "":
			if in.OriginalText != "" {
				return ErrInvalid
			}
			var a Turn
			e = tx.QueryRow(ctx, q.StoryBranches["History"], v.Branch.pk, in.AnchorBranchID, in.AnchorSceneID).Scan(&a.BranchID, &a.ID, &a.Revision, &a.Question, &a.Scene, &a.Finalization, &a.SourceTurnID, &a.MemoryRequest)
			if e != nil {
				return e
			}
			if a.MemoryRequest != nil || a.SourceTurnID != in.SourceTurnID {
				return ErrInvalid
			}
			anchor = a.Scene
			refs = a.Finalization.Evidence
		default:
			return ErrInvalid
		}
		cast := Cast(v.State, cards)
		person := func(name string) bool {
			return key(name) && name != "world" && (slices.Contains(cast, name) || strings.Contains(anchor, name))
		}
		revision := v.Branch.Revision + 1
		if e = applyMemories(&v.State, in.ID, revision, anchor, anchor, person, []MemoryChange{in.Memory}, refs); e != nil {
			return e
		}
		f := Finalization{Events: []Event{}, StateChanges: []Change{}, RelationshipChanges: []RelationshipChange{}, Memories: []MemoryChange{in.Memory}, Questions: v.State.Questions, Evidence: refs}
		if _, e = tx.Exec(ctx, q.StoryBranches["Append"], v.Branch.pk, in.ID, revision, in.OriginalText, "", f, sourceRun, v.State, &in); e != nil {
			return e
		}
		if _, e = tx.Exec(ctx, q.StoryBranches["Advance"], v.Branch.pk, v.State); e != nil {
			return e
		}
		v.Branch.Revision = revision
		out = Result{v, Turn{ID: in.ID, MemoryRequest: &in, BranchID: id, Revision: revision, Question: in.OriginalText, Finalization: f, SourceTurnID: in.SourceTurnID}}
		return nil
	})
	return
}

type RawTurn struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	Question string `json:"question"`
	Answer   string `json:"answer"`
	Chapter  string `json:"chapter"`
	Scene    string `json:"scene"`
}

func RawLog(ctx context.Context, db *pgxpool.Pool, scope Scope, branch string) ([]RawTurn, []Turn, error) {
	v, e := Get(ctx, db, scope, branch)
	if e != nil {
		return nil, nil, e
	}
	rows, e := db.Query(ctx, q.StoryBranches["RawExploration"], scope.Reader, scope.Work, scope.Session, v.Branch.Version)
	if e != nil {
		return nil, nil, e
	}
	defer rows.Close()
	logs := []RawTurn{}
	for rows.Next() {
		var r RawTurn
		if e = rows.Scan(&r.ID, &r.Status, &r.Question, &r.Answer, &r.Chapter, &r.Scene); e != nil {
			return nil, nil, e
		}
		logs = append(logs, r)
	}
	if e = rows.Err(); e != nil {
		return nil, nil, e
	}
	fiction, e := History(ctx, db, scope, branch)
	return logs, fiction, e
}

func WorkMemory(ctx context.Context, db *pgxpool.Pool, scope Scope, branch, sourceID, query string) ([]exploration.Card, error) {
	v, e := Get(ctx, db, scope, branch)
	if e != nil {
		return nil, e
	}
	var run string
	var cards []exploration.Card
	if e = db.QueryRow(ctx, q.StoryBranches["Source"], scope.Reader, scope.Work, scope.Session, v.Branch.Version, sourceID).Scan(&run, &cards); e != nil {
		return nil, e
	}
	out := []exploration.Card{}
	for _, card := range localCards(cards, scope.Work, v.Branch.Version) {
		if query == "" || strings.Contains(strings.ToLower(card.Title+" "+card.Text), strings.ToLower(query)) {
			out = append(out, card)
		}
	}
	return out, nil
}
