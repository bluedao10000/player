package reader

import (
	"context"
	"errors"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"folio.local/apps/agent/roleplay"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/readerquota"
	fixture "folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func roleplayRunCounts(t *testing.T, a explorationTestAPI, reader string, want [4]int) {
	t.Helper()
	var got [4]int
	err := a.db.QueryRow(a.ctx, fixture.RoleplayRunCounts, reader).Scan(&got[0], &got[1], &got[2], &got[3])
	if err != nil || got != want {
		t.Fatalf("running, completed, expired, charged = %v, want %v: %v", got, want, err)
	}
}

// A slow remote model must not hold any transaction, including during retries.
func TestRoleplayConcurrentAdmissionAndCredit(t *testing.T) {
	t.Setenv("FOLIO_READER_AI_QUOTA", "")
	a := newExplorationTestAPI(t, true)
	a.exec(t, fixture.SingleFreeCredit)
	work, chapter, scene, _, _ := roleplayFixture(t)
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	model := mockRoleplayReply(t, func(_, _ string) (string, int) {
		if calls.Add(1) == 1 {
			close(started)
			<-release
		}
		return "请等一下。", 200
	})
	t.Setenv("EXPLORATION_MODEL_BASE_URL", model.URL)
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	path := "roleplay/" + work + "/" + chapter
	if res := a.readerRequest("POST", path+"/confirm", map[string]bool{"watched": true}); res.Code != 200 {
		t.Fatal(res.Body)
	}
	first, second := eventID(), eventID()
	for _, session := range []string{first, second} {
		roleplaySnapshot(t, a.readerRequest("POST", path+"/sessions", map[string]string{
			"id": session, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity,
		}), 200)
	}
	room := path + "/sessions/" + first
	input := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "你愿意等我吗？"}
	results := make(chan *httptest.ResponseRecorder, 2)
	send := func() { results <- a.readerRequest("POST", room, input) }
	go send()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("model did not start")
	}
	roleplayRunCounts(t, a, a.reader, [4]int{1, 0, 0, 0})
	ctx, cancel := context.WithTimeout(a.ctx, 2*time.Second)
	defer cancel()
	if err := pgx.BeginFunc(ctx, a.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.LockReader, a.reader); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, q.LockRoleplaySession, a.reader, work, chapter, first)
		return err
	}); err != nil {
		t.Fatalf("inference held reader or session lock: %v", err)
	}
	go send()
	changed := input
	changed.Text = "相同 ID，不同正文"
	roleplayRerollCode(t, a.readerRequest("POST", room, changed), 409, "turn_in_progress")
	changed.ID = eventID()
	roleplayRerollCode(t, a.readerRequest("POST", room, changed), 409, "turn_in_progress")
	roleplayRerollCode(t, a.readerRequest("POST", path+"/sessions/"+second, changed), 402, "credits_exhausted")
	explore := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200)
	if res := a.request("POST", "tidepost?session="+explore.SessionID, exploreInput{ID: eventID(), Question: "还有余额吗？"}); res.Code != 402 {
		t.Fatalf("concurrent exploration took the reserved credit: %d %s", res.Code, res.Body)
	}
	unblock()
	for range 2 {
		res := roleplaySnapshot(t, <-results, 200)
		if len(res.State.Turns) != 1 || res.State.Turns[0].ID != input.ID {
			t.Fatalf("duplicate request did not replay the committed exchange: %+v", res.State)
		}
	}
	roleplaySnapshot(t, a.readerRequest("POST", room, input), 200)
	roleplayRunCounts(t, a, a.reader, [4]int{0, 1, 0, 1})
	if calls.Load() != 1 {
		t.Fatalf("duplicate model calls: %d", calls.Load())
	}
}

func TestRoleplayOrphanRecoveryAndLateReply(t *testing.T) {
	for _, guest := range []bool{false, true} {
		name := "member"
		if guest {
			name = "guest"
		}
		t.Run(name, func(t *testing.T) {
			t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
			t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "1")
			t.Setenv("FOLIO_GUEST_AI_DAILY_BUDGET", "1")
			a := newExplorationTestAPI(t, false)
			a.exec(t, fixture.SingleFreeCredit)
			work, chapter, scene, _, calls := roleplayFixture(t)
			path := "roleplay/" + work + "/" + chapter
			room := eventID()
			open := map[string]string{"id": room, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity}
			check := map[string]bool{"watched": true}
			identity := a.reader
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest("POST", "/", nil)
			var client trialClient
			if guest {
				client = (trialClient{api: a}).issue(t)
				identity = client.id
				client.call(t, "POST", path+"/confirm", check, 200)
				client.call(t, "POST", path+"/sessions", open, 200)
				c.Set("guest", true)
				c.Request.Header.Set("X-Guest-IP", client.ip)
			} else {
				if res := a.readerRequest("POST", path+"/confirm", check); res.Code != 200 {
					t.Fatal(res.Body)
				}
				roleplaySnapshot(t, a.readerRequest("POST", path+"/sessions", open), 200)
			}
			c.Set("reader", identity)
			input := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "丢失的请求"}
			run := roleplayRun{scope: roleplayScope{identity, work, chapter}, session: &roleplaySession{ID: room}, input: roleplayTurnRequest{Input: input}, locale: "zh-CN"}
			pub, err := run.scope.readerPublication(a.ctx, a.db)
			if err != nil {
				t.Fatal(err)
			}
			// Commit admission without starting a worker, as if the process died.
			if err = pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error { return run.admit(a.ctx, tx, c, pub) }); err != nil {
				t.Fatal(err)
			}
			roleplayRunCounts(t, a, identity, [4]int{1, 0, 0, 0})
			if err = pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error {
				if guest {
					return readerquota.CheckGuestTurn(a.ctx, tx, identity)
				}
				return readerquota.Reserve(a.ctx, tx, identity)
			}); !errors.Is(err, readerquota.ErrExhausted) && !errors.Is(err, readerquota.ErrGuestExhausted) {
				t.Fatalf("missing in-flight quota: %v", err)
			}
			a.exec(t, fixture.ExpireRoleplayDispatch, identity)
			a.exec(t, q.RecoverRoleplayRuns)
			a.exec(t, q.RecoverRoleplayRuns)
			roleplayRunCounts(t, a, identity, [4]int{0, 0, 1, 0})
			if err = pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error { return run.finish(a.ctx, tx, roleplay.State{Mode: roleplay.Ended}) }); !errors.Is(err, errRoleplayInterrupted) {
				t.Fatalf("stale worker could write: %v", err)
			}
			roomPath := path + "/sessions/" + room
			post := func(want int) {
				if guest {
					client.call(t, "POST", roomPath, input, want)
				} else {
					res := a.readerRequest("POST", roomPath, input)
					if res.Code != want {
						t.Fatalf("HTTP %d want %d: %s", res.Code, want, res.Body)
					}
				}
			}
			post(409)
			if calls.Load() != 0 {
				t.Fatal("expired run was dispatched again")
			}
			input.ID = eventID()
			post(200)
			post(200)
			charges := 1
			if guest {
				charges = 0
			}
			roleplayRunCounts(t, a, identity, [4]int{0, 1, 1, charges})
			if calls.Load() != 1 {
				t.Fatalf("unexpected calls: %d", calls.Load())
			}
		})
	}
}

func TestRoleplayRestrictedSettlementAndSessionChange(t *testing.T) {
	ensureReaderAppRole(t)
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	a := newExplorationTestAPI(t, false)
	a.exec(t, fixture.GrantLegacyReaderLanguagePermissions)
	cfg := a.db.Config()
	cfg.ConnConfig.RuntimeParams["role"] = "reader_app"
	limited, err := pgxpool.NewWithConfig(a.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(limited.Close)
	work, chapter, scene, _, _ := roleplayFixture(t)
	scope := roleplayScope{a.reader, work, chapter}
	room := eventID()
	a.exec(t, q.ConfirmEpisodeWatched, scope.args()...)
	a.exec(t, q.CreateRoleplaySession, append(scope.args(), room, scene.ID, 1)...)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	pub, err := scope.readerPublication(a.ctx, a.db)
	if err != nil {
		t.Fatal(err)
	}
	prepare := func() *roleplayRun {
		t.Helper()
		run := &roleplayRun{scope: scope, session: &roleplaySession{ID: room}, locale: "zh-CN", input: roleplayTurnRequest{Input: roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "怎么了？"}}}
		if err := pgx.BeginFunc(a.ctx, limited, func(tx pgx.Tx) error { return run.admit(a.ctx, tx, c, pub) }); err != nil {
			t.Fatal(err)
		}
		return run
	}
	finish := func(run *roleplayRun) error {
		return pgx.BeginFunc(a.ctx, limited, func(tx pgx.Tx) error { return run.finish(a.ctx, tx, roleplay.State{Mode: roleplay.Ended}) })
	}
	run := prepare()
	// A legacy writer can still commit while a rolling deployment drains.
	a.exec(t, q.SaveRoleplayTurn, append(run.args(), roleplay.State{Mode: roleplay.Acting, Turns: []roleplay.Exchange{{Input: roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "另一条消息"}, Answer: "收到。"}}})...)
	if err := finish(run); !errors.Is(err, errTurnConflict) {
		t.Fatalf("stale state replaced the previous writer: %v", err)
	}
	if _, err := limited.Exec(a.ctx, q.FailRoleplayRun, run.id); err != nil {
		t.Fatal(err)
	}
	roleplayRunCounts(t, a, a.reader, [4]int{})
	run = prepare()
	if err := finish(run); err != nil {
		t.Fatal(err)
	}
	if _, err := limited.Exec(a.ctx, q.FailRoleplayRun, run.id); err != nil {
		t.Fatal(err)
	}
	if _, err := limited.Exec(a.ctx, q.RecoverRoleplayRuns); err != nil {
		t.Fatal(err)
	}
	roleplayRunCounts(t, a, a.reader, [4]int{0, 1, 0, 1})
}

func TestRoleplayClaimDuringInference(t *testing.T) {
	a := newExplorationTestAPI(t, false)
	work, chapter, scene, _, _ := roleplayFixture(t)
	guest := (trialClient{api: a}).issue(t)
	scope := roleplayScope{guest.id, work, chapter}
	room := eventID()
	a.exec(t, q.ConfirmEpisodeWatched, scope.args()...)
	a.exec(t, q.CreateRoleplaySession, append(scope.args(), room, scene.ID, 1)...)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest("POST", "/", nil)
	c.Set("guest", true)
	c.Set("reader", guest.id)
	pub, err := scope.readerPublication(a.ctx, a.db)
	if err != nil {
		t.Fatal(err)
	}
	run := roleplayRun{scope: scope, session: &roleplaySession{ID: room}, locale: "zh-CN", input: roleplayTurnRequest{Input: roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "今晚下雨吗？"}}}
	if err := pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error { return run.admit(a.ctx, tx, c, pub) }); err != nil {
		t.Fatal(err)
	}
	var claimed bool
	if err := a.db.QueryRow(a.ctx, q.ClaimGuestTrial, tokenDigest(guest.token), a.reader).Scan(&claimed); err != nil || !claimed {
		t.Fatalf("claim=%v: %v", claimed, err)
	}
	var used int
	if err := a.db.QueryRow(a.ctx, q.GuestTurnsUsed, guest.id).Scan(&used); err != nil || used != 0 {
		t.Fatalf("orphaned reservation=%d: %v", used, err)
	}
	if err := pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error { return run.finish(a.ctx, tx, roleplay.State{Mode: roleplay.Ended}) }); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("claimed session accepted a late reply: %v", err)
	}
	roleplayRunCounts(t, a, a.reader, [4]int{})
	roleplayRunCounts(t, a, guest.id, [4]int{})
}
