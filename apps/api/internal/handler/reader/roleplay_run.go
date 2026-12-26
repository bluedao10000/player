package reader

import (
	"context"
	"encoding/json"
	"time"

	"folio.local/apps/agent/roleplay"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/modelusage"
	"folio.local/apps/api/internal/service/readerquota"
	"folio.local/apps/api/internal/service/roleplayrun"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var errRoleplayInterrupted = roleplayrun.ErrInterrupted

// Only the owner holds the model input and pre-turn state. A concurrent retry
// observes the same reservation without holding a connection while it waits.
type roleplayRun struct {
	scope   roleplayScope
	session *roleplaySession
	input   roleplayTurnRequest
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
	if !found || pub.Revision != r.session.Revision || !pub.Aired("cn", time.Now()) {
		return errRoleplayRevision
	}
	r.scene = scene
	return nil
}

func (s service) runRoleplay(ctx context.Context, c *gin.Context, r *roleplayRun) error {
	pub, err := r.scope.readerPublication(ctx, s.db)
	if err != nil {
		return err
	}
	if err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return r.admit(ctx, tx, c, pub)
	}); err != nil {
		return err
	}
	if r.waitFor != "" {
		return s.waitRoleplay(ctx, r)
	}
	if r.id == "" {
		// A stored reply or an exit never invokes the model.
		s.attachRoleplayStarters(ctx, &pub)
		r.session.present(pub)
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
	latest, err := r.scope.readerPublication(ctx, s.db)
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
	s.attachRoleplayStarters(ctx, &latest)
	r.session.present(latest)
	return nil
}

func (r *roleplayRun) admit(ctx context.Context, tx pgx.Tx, c *gin.Context, pub roleplay.Publication) error {
	if _, err := tx.Exec(ctx, q.LockReader, r.scope.reader); err != nil {
		return err
	}
	reroll := r.input.Action == roleplay.Reroll
	if reroll {
		var watched bool
		if err := tx.QueryRow(ctx, q.CheckEpisodeWatched, r.scope.args()...).Scan(&watched); err != nil {
			return err
		}
		if !watched {
			return errRoleplayUnwatched
		}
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
	if replayed, err := r.input.replay(session.State, r.locale); replayed || err != nil {
		return err
	}
	waitFor, hash, err := roleplayrun.Find(ctx, tx, r.args(), r.input.ID, r.input.Input, r.input.TargetID, r.locale)
	if err != nil || waitFor != "" {
		r.waitFor = waitFor
		return err
	}
	if reroll && session.State.RerollTarget() != r.input.TargetID {
		return roleplay.ErrRerollUnavailable
	}
	if r.input.Recommended && r.scene.Prompt != r.input.Text {
		return roleplay.ErrInvalidTurn
	}
	if !reroll && (r.input.Intent() != roleplay.Speak || session.State.Mode == roleplay.Ended) {
		next, err := roleplay.Turn(ctx, nil, r.scene, session.State, r.input.Input, r.locale)
		if err != nil {
			return err
		}
		session.State = next
		_, err = tx.Exec(ctx, q.SaveRoleplayTurn, append(r.args(), next)...)
		return err
	}

	var period *time.Time
	var daily bool
	guest := c.GetBool("guest")
	if guest {
		if err := readerquota.CheckGuestTurn(ctx, tx, r.scope.reader); err != nil {
			return err
		}
	} else {
		daily, err = readerquota.CheckRoleplayDay(ctx, tx, r.scope.reader)
		if err != nil {
			return err
		}
		start, err := readerquota.CreditPeriod(ctx, tx, r.scope.reader)
		if err != nil {
			return err
		}
		period = &start
	}
	r.id, err = roleplayrun.Start(ctx, tx, r.args(), r.input.ID, hash, period, daily)
	if err != nil {
		return err
	}
	if guest {
		c.Set("reroll", reroll)
		return reserveGuestTurn(ctx, tx, c, &r.id)
	}
	return nil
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
	var model roleplay.Model = streamRoleplay(provider)
	match, canary := resolveHarnessCanary(harnessFamilyRoleplay, provider.Model, r.session.ID)
	if canary {
		model = wrapRoleplayCanaryModel(model, match.Suffix)
	}
	var next roleplay.State
	if r.input.Action == roleplay.Reroll {
		next, err = roleplay.RerollReply(ctx, model, r.scene, r.session.State, r.input.TargetID, r.input.ID)
	} else {
		next, err = roleplay.Turn(ctx, model, r.scene, r.session.State, r.input.Input, r.locale)
	}
	if canary {
		emitHarnessTurnLog(match, classifyHarnessOutcome(ctx, err, ""))
	}
	return next, err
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
	pub, err := r.scope.readerPublication(ctx, s.db)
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
	if matched, err := r.input.replay(session.State, r.locale); err != nil {
		return err
	} else if !matched {
		return errTurnConflict
	}
	s.attachRoleplayStarters(ctx, &pub)
	session.present(pub)
	return nil
}
