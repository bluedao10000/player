package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/agent/suggestions"
	"folio.local/apps/api/internal/repository/queries/catalog"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/testsupport"
	"folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestRoleplaySuggestionsLifecycleCachingIsolationAndZeroSideEffects(t *testing.T) {
	ResetRoleplaySuggestionCachesForTest()
	t.Cleanup(ResetRoleplaySuggestionCachesForTest)

	db := testsupport.Database(t)
	ctx := context.Background()
	type readerIdentity struct{ id, token string }
	newReader := func(email string) (who readerIdentity) {
		t.Helper()
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, q.FindOrCreateReader, email).Scan(&who.id); err != nil {
				return err
			}
			var err error
			who.token, err = newSession(ctx, tx, who.id)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return who
	}
	owner := newReader("sugg-owner@example.invalid")
	other := newReader("sugg-other@example.invalid")

	work, chapter, scene, revision, _ := roleplayFixture(t)

	// Seed derived scene_openers into chat_suggestions for revision 1.
	pub := roleplay.Publication{Work: work, Chapter: chapter, Revision: 1, Scenes: []roleplay.Scene{scene}}
	openerIn := suggestions.SceneOpenerInputFromScene(pub, scene, suggestions.DefaultLocale)
	seedStarters, _ := json.Marshal([]string{"鞋都提到门外了，还不叫我？", "起这么早，要去哪？"})
	if _, err := db.Exec(ctx, catalog.UpsertChatSuggestions,
		suggestions.DefaultMarket, suggestions.DefaultLocale, string(suggestions.TaskSceneOpeners),
		work, openerIn.TargetKey(), openerIn.Digest(), suggestions.PolicyVersion,
		seedStarters, "", "fixture-model", []byte("{}"),
	); err != nil {
		t.Fatal(err)
	}

	router := gin.New()
	Routes(router, db)
	base := "/api/v1/reader/roleplay/" + work + "/" + chapter

	doReq := func(who readerIdentity, readerHeader, method, suffix string, body any) *httptest.ResponseRecorder {
		t.Helper()
		var raw []byte
		if body != nil {
			var err error
			raw, err = json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
		}
		req := httptest.NewRequest(method, base+suffix, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		if who.token != "" {
			req.Header.Set("Authorization", "Bearer "+who.token)
		}
		if readerHeader != "" {
			req.Header.Set("X-Reader-ID", readerHeader)
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}

	// 1. Public /status and unwatched GET must NEVER leak readerStarters.
	if st := doReq(readerIdentity{}, "", "GET", "/status", nil); st.Code != 200 || strings.Contains(st.Body.String(), "鞋都提到门外") {
		t.Fatalf("public status leaked starters: %d %s", st.Code, st.Body)
	}
	if unwatched := doReq(owner, owner.id, "GET", "", nil); unwatched.Code != 200 || strings.Contains(unwatched.Body.String(), "鞋都提到门外") {
		t.Fatalf("unwatched episode leaked starters: %d %s", unwatched.Code, unwatched.Body)
	}

	// 2. After confirming watched, readerStarters appear on episode entries & session entry.
	confirm := doReq(owner, owner.id, "POST", "/confirm", map[string]any{"watched": true, "expectedRevision": 1, "expectedEpisode": 4})
	if confirm.Code != 200 || !strings.Contains(confirm.Body.String(), "鞋都提到门外了，还不叫我？") {
		t.Fatalf("watched episode missing readerStarters: %d %s", confirm.Code, confirm.Body)
	}

	// Feature switch off immediately removes readerStarters without touching DB.
	t.Setenv("CHAT_OPENING_SUGGESTIONS_ENABLED", "false")
	if disabledRes := doReq(owner, owner.id, "GET", "", nil); disabledRes.Code != 200 || strings.Contains(disabledRes.Body.String(), "鞋都提到门外") {
		t.Fatalf("CHAT_OPENING_SUGGESTIONS_ENABLED=false still returned starters: %s", disabledRes.Body)
	}
	t.Setenv("CHAT_OPENING_SUGGESTIONS_ENABLED", "true")

	// 3. Create session & send turn 1.
	sessionID := eventID()
	created := doReq(owner, owner.id, "POST", "/sessions", map[string]any{
		"id": sessionID, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity,
		"expectedRevision": 1, "expectedCharacter": scene.Character,
	})
	if created.Code != 200 {
		t.Fatalf("create session failed: %d %s", created.Code, created.Body)
	}
	turn1ID := eventID()
	turn1Res := doReq(owner, owner.id, "POST", "/sessions/"+sessionID, roleplay.Input{
		ID: turn1ID, Action: roleplay.Speak, Text: "鞋都提到门外了，还不叫我？",
	})
	if turn1Res.Code != 200 {
		t.Fatalf("turn 1 failed: %d %s", turn1Res.Code, turn1Res.Body)
	}

	// Snapshot DB state BEFORE calling /suggestions to prove ZERO side effects!
	var beforeCredits, beforeDaily int
	var beforeState string
	var beforeUpdated time.Time
	if err := db.QueryRow(ctx, fixtures.CountRoleplayUsage, owner.id).Scan(&beforeCredits); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, fixtures.CountReaderDailyTurns, owner.id).Scan(&beforeDaily); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, fixtures.ReadRoleplaySessionSnapshot, owner.id, work, chapter, sessionID).Scan(&beforeState, &beforeUpdated); err != nil {
		t.Fatal(err)
	}

	// 4. Configure slow-ish stub suggestion model to prove singleflight coalescing on 4 concurrent clicks!
	var suggCalls atomic.Int32
	gate := make(chan struct{})
	roleplaySuggestionsModelOverride = suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		suggCalls.Add(1)
		// Verify private Goal never leaked to suggestion model!
		if strings.Contains(prompt, "悄悄离开") {
			t.Errorf("private scene goal leaked to suggestion model: %s", prompt)
		}
		select {
		case <-gate:
		case <-ctx.Done():
			return "", ctx.Err()
		}
		return `[{"text":"那你现在先把门把手松开。","refIds":["m1"]},{"text":"不走不行吗？","refIds":["m1"]}]`, nil
	})
	t.Cleanup(func() { roleplaySuggestionsModelOverride = nil })

	var wg sync.WaitGroup
	responses := make([]*httptest.ResponseRecorder, 4)
	for i := range 4 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			responses[idx] = doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{
				"turnId": turn1ID, "locale": "zh-CN",
			})
		}(i)
	}
	time.Sleep(40 * time.Millisecond)
	close(gate)
	wg.Wait()

	if calls := suggCalls.Load(); calls != 1 {
		t.Fatalf("expected singleflight to coalesce 4 concurrent clicks into 1 model call, got %d", calls)
	}
	for i, r := range responses {
		if r.Code != 200 {
			t.Fatalf("concurrent req %d failed: %d %s", i, r.Code, r.Body)
		}
		if cc := r.Header().Get("Cache-Control"); cc != "private, no-store" {
			t.Fatalf("wrong Cache-Control %q", cc)
		}
		if strings.Contains(r.Body.String(), "refIds") {
			t.Fatalf("internal refIds leaked to browser: %s", r.Body)
		}
		var out roleplaySuggestionsResponse
		if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil || out.TurnID != turn1ID || len(out.Suggestions) != 2 {
			t.Fatalf("unexpected suggestions body: %s (%v)", r.Body, err)
		}
	}

	// 5. Repeat click hits private cache (still 1 model call!).
	cachedRes := doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn1ID})
	if cachedRes.Code != 200 || suggCalls.Load() != 1 {
		t.Fatalf("expected cache hit with 1 total call, code=%d calls=%d", cachedRes.Code, suggCalls.Load())
	}

	// 6. Account switch (X-Reader-ID mismatch -> 409) & cross-reader isolation (other reader -> 404).
	if mismatch := doReq(owner, other.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn1ID}); mismatch.Code != 409 {
		t.Fatalf("account switch expected 409, got %d %s", mismatch.Code, mismatch.Body)
	}
	if foreign := doReq(other, other.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn1ID}); foreign.Code != 403 && foreign.Code != 404 {
		t.Fatalf("other reader must be denied, got %d %s", foreign.Code, foreign.Body)
	}

	// 7. Verify ZERO quota, credit, or session-state mutation!
	var afterCredits, afterDaily int
	var afterState string
	var afterUpdated time.Time
	if err := db.QueryRow(ctx, fixtures.CountRoleplayUsage, owner.id).Scan(&afterCredits); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, fixtures.CountReaderDailyTurns, owner.id).Scan(&afterDaily); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, fixtures.ReadRoleplaySessionSnapshot, owner.id, work, chapter, sessionID).Scan(&afterState, &afterUpdated); err != nil {
		t.Fatal(err)
	}
	if beforeCredits != afterCredits || beforeDaily != afterDaily || beforeState != afterState || !beforeUpdated.Equal(afterUpdated) {
		t.Fatalf("suggestions mutated reader state! credits %d->%d daily %d->%d updated %v->%v",
			beforeCredits, afterCredits, beforeDaily, afterDaily, beforeUpdated, afterUpdated)
	}

	// 8. Reroll invalidation: mutate turn 1 with rerollId and verify old rerollId="" is rejected (409) while new rerollId calls model fresh.
	rerollID := eventID()
	var state roleplay.State
	if err := json.Unmarshal([]byte(beforeState), &state); err != nil {
		t.Fatal(err)
	}
	state.Turns[0].Answer = "别碰。你手上有伤。"
	state.Turns[0].RerollID = rerollID
	if _, err := db.Exec(ctx, q.SaveRoleplayTurn, owner.id, work, chapter, sessionID, state); err != nil {
		t.Fatal(err)
	}
	roleplaySuggestionsModelOverride = suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		suggCalls.Add(1)
		return `[{"text":"好，不碰。那你也小心点。","refIds":["m1"]}]`, nil
	})
	if stale := doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn1ID}); stale.Code != 409 {
		t.Fatalf("stale pre-reroll request expected 409, got %d %s", stale.Code, stale.Body)
	}
	freshReroll := doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn1ID, "rerollId": rerollID})
	if freshReroll.Code != 200 || !strings.Contains(freshReroll.Body.String(), "好，不碰。那你也小心点。") || suggCalls.Load() != 2 {
		t.Fatalf("post-reroll suggestions failed: code=%d calls=%d body=%s", freshReroll.Code, suggCalls.Load(), freshReroll.Body)
	}

	// 9. Timeout fallback leaves normal roleplay turn healthy.
	t.Setenv("ROLEPLAY_SUGGESTIONS_TIMEOUT_MS", "500")
	ResetRoleplaySuggestionCachesForTest()
	roleplaySuggestionsModelOverride = suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	})
	if timedOut := doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn1ID, "rerollId": rerollID}); timedOut.Code != 504 {
		t.Fatalf("expected 504 timeout, got %d %s", timedOut.Code, timedOut.Body)
	}
	// Normal speak turn still works cleanly right after timeout!
	turn2ID := eventID()
	if turn2 := doReq(owner, owner.id, "POST", "/sessions/"+sessionID, roleplay.Input{ID: turn2ID, Action: roleplay.Speak, Text: "我没事。"}); turn2.Code != 200 {
		t.Fatalf("normal turn blocked after suggestion timeout: %d %s", turn2.Code, turn2.Body)
	}

	// 10. Feature switch off returns empty suggestions without calling model, while normal turns keep working.
	t.Setenv("ROLEPLAY_NEXT_SUGGESTIONS_ENABLED", "false")
	callsBeforeOff := suggCalls.Load()
	offRes := doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn2ID})
	if offRes.Code != 200 || !strings.Contains(offRes.Body.String(), `"suggestions":[]`) || suggCalls.Load() != callsBeforeOff {
		t.Fatalf("disabled switch failed: code=%d calls=%d->%d body=%s", offRes.Code, callsBeforeOff, suggCalls.Load(), offRes.Body)
	}
	t.Setenv("ROLEPLAY_NEXT_SUGGESTIONS_ENABLED", "true")

	// 11. Revision bump immediately invalidates session suggestions (409).
	revision.Store(2)
	if bumped := doReq(owner, owner.id, "POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turn2ID}); bumped.Code != 409 {
		t.Fatalf("revision bump expected 409, got %d %s", bumped.Code, bumped.Body)
	}
}

func TestGuestRoleplaySuggestionsDoNotConsumeGuestTrialQuota(t *testing.T) {
	ResetRoleplaySuggestionCachesForTest()
	t.Cleanup(ResetRoleplaySuggestionCachesForTest)

	db := testsupport.Database(t)
	ctx := context.Background()
	work, chapter, scene, _, _ := roleplayFixture(t)
	router := gin.New()
	Routes(router, db)

	// Provision guest session
	guestReq := httptest.NewRequest("POST", "/api/v1/reader/guest/session", nil)
	guestReq.Header.Set("X-Guest-IP", "203.0.113.42")
	guestRes := httptest.NewRecorder()
	router.ServeHTTP(guestRes, guestReq)
	if guestRes.Code != 200 {
		t.Fatalf("guest session failed: %d %s", guestRes.Code, guestRes.Body)
	}
	var guest struct {
		ID    string `json:"id"`
		Token string `json:"token"`
	}
	if err := json.Unmarshal(guestRes.Body.Bytes(), &guest); err != nil {
		t.Fatal(err)
	}

	doGuest := func(method, suffix string, body any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "/api/v1/reader/roleplay/"+work+"/"+chapter+suffix, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Guest-Token", guest.Token)
		req.Header.Set("X-Guest-IP", "203.0.113.42")
		req.Header.Set("X-Reader-ID", guest.ID)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}

	if res := doGuest("POST", "/confirm", map[string]any{"watched": true}); res.Code != 200 {
		t.Fatalf("guest confirm failed: %d %s", res.Code, res.Body)
	}
	sessionID := eventID()
	if res := doGuest("POST", "/sessions", map[string]any{"id": sessionID, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity}); res.Code != 200 {
		t.Fatalf("guest create session failed: %d %s", res.Code, res.Body)
	}
	turnID := eventID()
	if res := doGuest("POST", "/sessions/"+sessionID, roleplay.Input{ID: turnID, Action: roleplay.Speak, Text: "醒了吗？"}); res.Code != 200 {
		t.Fatalf("guest turn failed: %d %s", res.Code, res.Body)
	}

	var beforeGuestTurns int
	if err := db.QueryRow(ctx, fixtures.CountGuestActivity, guest.ID).Scan(&beforeGuestTurns); err != nil || beforeGuestTurns < 1 {
		t.Fatalf("expected guest activity before suggestions, got %d (err=%v)", beforeGuestTurns, err)
	}

	roleplaySuggestionsModelOverride = suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		return `[{"text":"我等你半天了。","refIds":["m1"]}]`, nil
	})
	t.Cleanup(func() { roleplaySuggestionsModelOverride = nil })

	suggRes := doGuest("POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turnID})
	if suggRes.Code != 200 || !strings.Contains(suggRes.Body.String(), "我等你半天了。") {
		t.Fatalf("guest suggestions failed: %d %s", suggRes.Code, suggRes.Body)
	}

	var afterGuestTurns int
	if err := db.QueryRow(ctx, fixtures.CountGuestActivity, guest.ID).Scan(&afterGuestTurns); err != nil || afterGuestTurns != beforeGuestTurns {
		t.Fatalf("guest suggestions consumed guest trial quota! %d -> %d (err=%v)", beforeGuestTurns, afterGuestTurns, err)
	}

	// Verify real model_usage ledger recording when going through aiprovider.CompanionConfig() (no override).
	roleplaySuggestionsModelOverride = nil
	ResetRoleplaySuggestionCachesForTest()
	// Use a dedicated local fake OpenAI-compatible responses endpoint returning valid suggestion JSON.
	suggUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: " + `{"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":42,"output_tokens":18,"total_tokens":60},"output":[{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"[{\"text\":\"别光站着，进来坐。\",\"refIds\":[\"m1\"]}]"}]}]}}` + "\n\n"))
	}))
	t.Cleanup(suggUpstream.Close)
	t.Setenv("EXPLORATION_MODEL_BASE_URL", suggUpstream.URL)
	t.Setenv("EXPLORATION_MODEL_MODEL", "fixture-sugg")
	t.Setenv("EXPLORATION_MODEL_API", "responses")

	ledgerRes := doGuest("POST", "/sessions/"+sessionID+"/suggestions", map[string]any{"turnId": turnID})
	if ledgerRes.Code != 200 || !strings.Contains(ledgerRes.Body.String(), "别光站着，进来坐。") {
		t.Fatalf("live-provider suggestions path failed: %d %s", ledgerRes.Code, ledgerRes.Body)
	}
	var usageRows int
	if err := db.QueryRow(ctx, fixtures.CountSuggestionModelUsage).Scan(&usageRows); err != nil || usageRows != 1 {
		t.Fatalf("expected 1 independent model_usage row for roleplay-suggestions, got %d (err=%v)", usageRows, err)
	}
	if err := db.QueryRow(ctx, fixtures.CountGuestActivity, guest.ID).Scan(&afterGuestTurns); err != nil || afterGuestTurns != beforeGuestTurns {
		t.Fatalf("live-provider suggestions mutated guest quota: %d -> %d", beforeGuestTurns, afterGuestTurns)
	}
}
