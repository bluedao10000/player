package reader

import (
	"context"
	"encoding/json"
	"time"

	"folio.local/apps/agent/compat/global/roleplay"
	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/modelusage"
	"folio.local/apps/api/global/internal/service/readerquota"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/roleplayrun"
	"github.com/jackc/pgx/v5"
)

var errRoleplayInterrupted = roleplayrun.ErrInterrupted

// Only the owner holds the model input and pre-turn state. A concurrent retry
// observes the same reservation without holding a connection while it waits.
type roleplayRun struct {
	scope   roleplayScope
	session *roleplaySession
	input   roleplay.Input
	locale  string
	id      string
	waitFor string
	before  []byte
	scene   roleplay.Scene
}

func (r *roleplayRun) args() []any {
	return append(r.scope.args(), r.session.ID)
}

func (r *roleplayRun) checkPublication(pub roleplay.Publication) error {
	scene, found := pub.Scene(r.session.Scene)
	if !found || pub.Revision != r.session.Revision || !pub.Aired(r.scope.region, time.Now()) {
		return errRoleplayRevision
	}
	r.scene = scene
	return nil
}

func (s service) runRoleplay(ctx context.Context, r *roleplayRun) error {
	pub, err := r.scope.publication(ctx)
	if err != nil {
		return err
	}
	if err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return r.admit(ctx, tx, pub)
	}); err != nil {
		return err
	}
	if r.waitFor != "" {
		return s.waitRoleplay(ctx, r)
	}
	if r.id == "" {
		// A stored reply or an exit never invokes the model.
		r.session.present(r.scope, pub)
		return nil
	}

	// A lost commit acknowledgement is safe. A completed run can no longer
	// transition to failed. If cleanup itself fails the expiry scan takes over.
	committed := false
	defer func() {
		if !committed {
			roleplayrun.Fail(s.db, r.id)
		}
	}()
	next, err := s.generateRoleplay(ctx, r)
	if err != nil {
		return err
	}
	latest, err := r.scope.publication(ctx)
	if err != nil {
		return err
	}
	if err = r.checkPublication(latest); err != nil {
		return err
	}
	if err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return r.finish(ctx, tx, next)
	}); err != nil {
		return err
	}
	committed = true
	r.session.State = next
	r.session.present(r.scope, latest)
	return nil
}

func (r *roleplayRun) admit(ctx context.Context, tx pgx.Tx, pub roleplay.Publication) error {
	if _, err := tx.Exec(ctx, q.LockReader, r.scope.reader); err != nil {
		return err
	}
	session := r.session
	if err := tx.QueryRow(ctx, q.LockRoleplaySession, r.args()...).Scan(&session.Scene, &session.Revision, &r.before); err != nil {
		return err
	}
	if err := json.Unmarshal(r.before, &session.State); err != nil {
		return err
	}
	if err := r.checkPublication(pub); err != nil {
		return err
	}
	if replayed, err := r.replay(); replayed || err != nil {
		return err
	}
	waitFor, hash, err := roleplayrun.Find(ctx, tx, r.args(), r.input.ID, r.input, r.locale)
	if err != nil || waitFor != "" {
		r.waitFor = waitFor
		return err
	}
	if r.input.Recommended && r.scene.Prompt != r.input.Text {
		return roleplay.ErrInvalidTurn
	}
	if r.input.Intent() != roleplay.Speak || session.State.Mode != roleplay.Acting {
		next, err := roleplay.Turn(ctx, nil, r.scene, session.State, r.input, r.locale)
		if err != nil {
			return err
		}
		session.State = next
		_, err = tx.Exec(ctx, q.SaveRoleplayTurn, append(r.args(), next)...)
		return err
	}

	daily, err := readerquota.CheckRoleplayDay(ctx, tx, r.scope.reader)
	if err != nil {
		return err
	}
	period, err := readerquota.CreditPeriod(ctx, tx, r.scope.reader)
	if err != nil {
		return err
	}
	r.id, err = roleplayrun.Start(ctx, tx, r.args(), r.input.ID, hash, &period, daily)
	return err
}

func (r *roleplayRun) replay() (bool, error) {
	for _, turn := range r.session.State.Turns {
		if turn.ID == r.input.ID {
			if turn.Input != r.input || turn.Locale != r.locale {
				return false, errTurnConflict
			}
			return true, nil
		}
	}
	return false, nil
}

func (s service) generateRoleplay(ctx context.Context, r *roleplayRun) (roleplay.State, error) {
	select {
	case roleplaySlots <- struct{}{}:
		defer func() { <-roleplaySlots }()
	default:
		return roleplay.State{}, errRoleplayBusy
	}
	provider, err := aiprovider.CompanionConfig()
	if err != nil {
		return roleplay.State{}, err
	}
	provider.Purpose, provider.Subject = "content", "roleplay/"+r.id
	provider.Record = func(ctx context.Context, event modelusage.Event) error {
		return modelusage.Save(ctx, s.db, event)
	}
	return roleplay.Turn(ctx, streamRoleplay(provider), r.scene, r.session.State, r.input, r.locale)
}

func (r *roleplayRun) finish(ctx context.Context, tx pgx.Tx, next roleplay.State) error {
	return roleplayrun.Finish(ctx, tx, r.args(), r.id, r.session.Scene, r.session.Revision, r.before, next)
}

func (s service) waitRoleplay(ctx context.Context, r *roleplayRun) error {
	if err := roleplayrun.Wait(ctx, s.db, r.waitFor); err != nil {
		return err
	}
	// Replay from the current session, including any turns committed since this
	// caller started waiting. Never retry the external dispatch here.
	pub, err := r.scope.publication(ctx)
	if err != nil {
		return err
	}
	session := r.session
	if err = s.db.QueryRow(ctx, q.FindRoleplaySession, r.args()...).Scan(&session.Scene, &session.Revision, &session.State); err != nil {
		return err
	}
	if err = r.checkPublication(pub); err != nil {
		return err
	}
	if matched, err := r.replay(); err != nil {
		return err
	} else if !matched {
		return errTurnConflict
	}
	session.present(r.scope, pub)
	return nil
}
