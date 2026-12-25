package reader

import (
	"context"
	"errors"
	"testing"
	"time"

	"folio.local/apps/agent/compat/global/roleplay"
	q "folio.local/apps/api/global/internal/repository/queries/reader"
	account "folio.local/apps/api/global/internal/service/reader"
	"folio.local/apps/api/global/internal/service/readerquota"
	"folio.local/apps/api/global/internal/testsupport"
	fixture "folio.local/apps/api/global/internal/testsupport/fixtures"
	"folio.local/apps/api/internal/service/roleplayrun"
	"github.com/jackc/pgx/v5"
)

func TestGlobalRoleplayReservation(t *testing.T) {
	t.Setenv("FOLIO_MARKET", "global")
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	db := testsupport.Database(t)
	ctx := account.WithGlobal(t.Context(), false)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(fixture.SingleFreeCredit)
	var reader string
	if err := db.QueryRow(ctx, q.FindOrCreateReader, "global-dialogue@example.invalid").Scan(&reader); err != nil {
		t.Fatal(err)
	}
	scope := roleplayScope{reader, "sample", "episode-1", "global"}
	exec(q.ConfirmEpisodeWatched, scope.args()...)
	pub := roleplay.Publication{Work: scope.work, Chapter: scope.chapter, Revision: 3, Episode: 1, Regions: map[string]time.Time{"global": time.Now().Add(-time.Hour)}, Scenes: []roleplay.Scene{{ID: "room"}}}
	room, second := eventID(), eventID()
	for _, id := range []string{room, second} {
		exec(q.CreateRoleplaySession, append(scope.args(), id, "room", pub.Revision)...)
	}
	input := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "Who is there?"}
	attempt := func(id string, locale string, in roleplay.Input, want error) *roleplayRun {
		t.Helper()
		run := &roleplayRun{scope: scope, input: in, locale: locale, session: &roleplaySession{ID: id}}
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return run.admit(ctx, tx, pub) })
		if !errors.Is(err, want) {
			t.Fatalf("admission %v, want %v", err, want)
		}
		return run
	}
	finish := func(run *roleplayRun) error {
		next := roleplay.State{Mode: roleplay.Acting, Turns: []roleplay.Exchange{{Input: run.input, Locale: run.locale, Answer: "Hello."}}}
		return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return run.finish(ctx, tx, next) })
	}
	owner := attempt(room, "en", input, nil)
	if owner.id == "" {
		t.Fatal("missing reservation")
	}
	duplicate := attempt(room, "en", input, nil)
	if duplicate.waitFor != owner.id || duplicate.id != "" {
		t.Fatal("concurrent retry acquired another generation")
	}
	attempt(room, "ja", input, errTurnConflict)
	attempt(second, "en", input, readerquota.ErrCreditsExhausted)
	if err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { _, err := readerquota.CreditPeriod(ctx, tx, reader); return err }); !errors.Is(err, readerquota.ErrCreditsExhausted) {
		t.Fatalf("other flows can spend reserved credit: %v", err)
	}
	roleplayrun.Fail(db, owner.id)
	late := attempt(room, "en", input, nil)
	exec(fixture.ExpireRoleplayDispatch, reader)
	if err := roleplayrun.Recover(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := finish(late); !errors.Is(err, errRoleplayInterrupted) {
		t.Fatalf("late dispatch: %v", err)
	}
	attempt(room, "en", input, errRoleplayInterrupted)
	input.ID = eventID()
	owner = attempt(room, "en", input, nil)
	if err := finish(owner); err != nil {
		t.Fatal(err)
	}
	if replay := attempt(room, "en", input, nil); replay.id != "" || len(replay.session.State.Turns) != 1 {
		t.Fatal("completed turn did not replay")
	}
	attempt(second, "en", input, readerquota.ErrCreditsExhausted)
	var debits, daily int
	if err := db.QueryRow(ctx, fixture.CountRoleplayUsage, reader).Scan(&debits); err != nil || debits != 1 {
		t.Fatalf("debits %d: %v", debits, err)
	}
	if err := db.QueryRow(context.Background(), fixture.ExploreRuntimeQuota, reader).Scan(&daily); err != nil || daily != 1 {
		t.Fatalf("daily %d: %v", daily, err)
	}
}
