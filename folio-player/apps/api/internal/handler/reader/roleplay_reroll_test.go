package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	q "anime-agent/api/internal/repository/queries/reader"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"folio.local/agent/roleplay"
)

func TestRoleplayRerollPersistsOnceAndRollsBackOnFailure(t *testing.T) {
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	api := newExplorationTestAPI(t, false)
	work, chapter, scene, revision, _ := roleplayFixture(t)
	var calls, phase atomic.Int32
	started := make(chan struct{}, 1)
	model := mockRoleplayReply(t, func(instructions, prompt string) (string, int) {
		calls.Add(1)
		if strings.Contains(prompt, "rerollId") || strings.Contains(prompt, "废弃回答") {
			t.Errorf("model saw discarded dialogue metadata: %s", prompt)
		}
		reroll := strings.Contains(instructions, "同一句话，换一种接法。")
		switch {
		case reroll && phase.Load() == 1:
			return "废弃回答！", 200
		case reroll && phase.Load() == 2:
			return "", 400
		case reroll && phase.Load() == 3:
			started <- struct{}{}
			return "", 0
		case reroll && phase.Load() == 4:
			revision.Store(2)
			return "未保存的替换答案。", 200
		case reroll:
			if !strings.Contains(prompt, "第一轮的答复。") || !strings.Contains(prompt, "第二问") {
				t.Errorf("reroll did not use the original question and preceding answer: %s", prompt)
			}
			return "新的角色回复。", 200
		case strings.Contains(prompt, "第三问"):
			if !strings.Contains(prompt, "新的角色回复。") {
				t.Errorf("next turn did not receive the replacement: %s", prompt)
			}
			return "第三轮的答复。", 200
		case strings.Contains(prompt, "第二问"):
			return "废弃回答。", 200
		default:
			return "第一轮的答复。", 200
		}
	})
	t.Setenv("EXPLORATION_MODEL_BASE_URL", model.URL)
	path := "roleplay/" + work + "/" + chapter
	start := api.readerRequest("POST", path+"/confirm", map[string]bool{"watched": true})
	if start.Code != 200 {
		t.Fatalf("watch confirmation: %s", start.Body)
	}
	room := eventID()
	roleplayRerollSnapshot(t, api.readerRequest("POST", path+"/sessions", map[string]string{
		"id": room, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity,
	}), 200)
	roomPath := path + "/sessions/" + room
	first := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "第一问"}
	second := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "第二问"}
	request := func(turn any, status int) roleplaySession {
		t.Helper()
		return roleplayRerollSnapshot(t, api.readerRequest("POST", roomPath, turn), status)
	}
	request(first, 200)
	current := request(second, 200)
	if !current.RerollAvailable || current.State.Turns[1].Answer != "废弃回答。" {
		t.Fatalf("latest turn was not eligible: %+v", current)
	}
	reroll := roleplayTurnRequest{Input: roleplay.Input{ID: eventID(), Action: roleplay.Reroll}, TargetID: second.ID, Locale: json.RawMessage(`"en"`)}
	assertUsage := func(want, wantCalls int) {
		t.Helper()
		var used, daily int
		if err := api.db.QueryRow(api.ctx, fixture.CountRoleplayUsage, api.reader).Scan(&used); err != nil || used != want {
			t.Fatalf("charged %d turns, want %d: %v", used, want, err)
		}
		if err := api.db.QueryRow(api.ctx, fixture.ExploreRuntimeQuota, api.reader).Scan(&daily); err != nil || daily != want {
			t.Fatalf("daily quota used %d, want %d: %v", daily, want, err)
		}
		if calls.Load() != int32(wantCalls) {
			t.Fatalf("generation ran %d times, want %d", calls.Load(), wantCalls)
		}
	}
	stale := reroll
	stale.TargetID = first.ID
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, stale), 409, "reroll_unavailable")
	withText := reroll
	withText.Text = "不应重发的问题"
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, withText), 400, "invalid_request")
	assertUsage(2, 2)
	phase.Store(1)
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, reroll), 503, "reroll_same_reply")
	phase.Store(2)
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, reroll), 503, "unavailable")
	if after := roleplayRerollSnapshot(t, api.readerRequest("GET", roomPath, nil), 200); after.State.Turns[1] != current.State.Turns[1] {
		t.Fatalf("failed generation changed original: %+v", after)
	}
	assertUsage(2, 4)

	phase.Store(3)
	ctx, cancel := context.WithCancel(api.ctx)
	defer cancel()
	body, _ := json.Marshal(reroll)
	interrupted := httptest.NewRequest("POST", "/api/v1/reader/"+roomPath, bytes.NewReader(body)).WithContext(ctx)
	interrupted.Header.Set("Content-Type", "application/json")
	interrupted.Header.Set("Authorization", "Bearer "+api.token)
	interrupted.Header.Set("X-Reader-ID", api.reader)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		api.router.ServeHTTP(httptest.NewRecorder(), interrupted)
	}()
	select {
	case <-started:
		cancel()
	case <-time.After(5 * time.Second):
		t.Fatal("model did not start for cancellation")
	}
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("cancelled activity did not finish")
	}
	assertUsage(2, 5)

	phase.Store(0)
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- api.readerRequest("POST", roomPath, reroll) }()
	}
	for range 2 {
		after := roleplayRerollSnapshot(t, <-results, 200)
		if len(after.State.Turns) != 2 || after.RerollAvailable || after.Opening != current.Opening ||
			after.State.Turns[0] != current.State.Turns[0] || after.State.Turns[1].Input != second ||
			after.State.Turns[1].Locale != "zh-CN" || after.State.Turns[1].Answer != "新的角色回复。" || after.State.Turns[1].RerollID != reroll.ID {
			t.Fatalf("reroll did not replace exactly one answer: %+v", after)
		}
	}
	assertUsage(3, 6)
	repeat := reroll
	repeat.ID = eventID()
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, repeat), 409, "reroll_unavailable")
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, roleplay.Input{ID: reroll.ID, Action: roleplay.Speak, Text: "重用操作 ID"}), 409, "turn_in_progress")
	request(second, 200)
	third := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "第三问"}
	request(third, 200)
	if replay := request(reroll, 200); len(replay.State.Turns) != 3 || !replay.RerollAvailable {
		t.Fatalf("replay overwrote a newer turn: %+v", replay)
	}
	assertUsage(4, 7)
	phase.Store(4)
	roleplayRerollCode(t, api.readerRequest("POST", roomPath, roleplayTurnRequest{
		Input: roleplay.Input{ID: eventID(), Action: roleplay.Reroll}, TargetID: third.ID,
	}), 409, "revision_changed")
	restored := roleplayRerollSnapshot(t, api.readerRequest("GET", roomPath, nil), 200)
	if restored.RerollAvailable || restored.State.Turns[2].Answer != "第三轮的答复。" {
		t.Fatalf("publication changed during reroll and discarded the original: %+v", restored)
	}
	assertUsage(4, 8)
}

func TestRoleplayRerollUsesGuestTrialAllowance(t *testing.T) {
	t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "2")
	api := newExplorationTestAPI(t, false)
	work, chapter, scene, _, _ := roleplayFixture(t)
	var calls atomic.Int32
	model := mockRoleplayReply(t, func(_, _ string) (string, int) {
		return fmt.Sprintf("选项 %d", calls.Add(1)), 200
	})
	t.Setenv("EXPLORATION_MODEL_BASE_URL", model.URL)
	guest := (trialClient{api: api}).issue(t)
	other := (trialClient{api: api}).issue(t)
	path := "roleplay/" + work + "/" + chapter
	room := eventID()
	guest.call(t, "POST", path+"/confirm", map[string]bool{"watched": true}, 200)
	guest.call(t, "POST", path+"/sessions", map[string]string{"id": room, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity}, 200)
	roomPath := path + "/sessions/" + room
	first := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "继续说。"}
	reroll := roleplayTurnRequest{Input: roleplay.Input{ID: eventID(), Action: roleplay.Reroll}, TargetID: first.ID}
	guest.call(t, "POST", roomPath, first, 200)
	other.call(t, "POST", roomPath, reroll, 403)
	other.call(t, "POST", path+"/confirm", map[string]bool{"watched": true}, 200)
	other.call(t, "POST", roomPath, reroll, 404)
	for range 2 {
		guest.call(t, "POST", roomPath, reroll, 200)
	}
	guest.call(t, "POST", roomPath, roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "再开一轮"}, 401)
	var used, credits int
	if err := api.db.QueryRow(api.ctx, q.GuestTurnsUsed, guest.id).Scan(&used); err != nil || used != 2 || calls.Load() != 2 {
		t.Fatalf("guest reroll used %d turns across %d generations: %v", used, calls.Load(), err)
	}
	if err := api.db.QueryRow(api.ctx, fixture.CountRoleplayUsage, guest.id).Scan(&credits); err != nil || credits != 0 {
		t.Fatalf("guest unexpectedly used account credits: %d %v", credits, err)
	}
}

func mockRoleplayReply(t *testing.T, reply func(instructions, prompt string) (string, int)) *httptest.Server {
	t.Helper()
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Input []struct{ Content string } }
		if r.URL.Path != "/responses" || json.NewDecoder(r.Body).Decode(&input) != nil || len(input.Input) != 2 {
			t.Error("unexpected model request")
			http.Error(w, "invalid request", 400)
			return
		}
		answer, status := reply(input.Input[0].Content, input.Input[1].Content)
		if status == 0 {
			<-r.Context().Done()
			return
		}
		if status != 200 {
			http.Error(w, "unavailable", status)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		text, _ := json.Marshal(answer)
		fmt.Fprintf(w, "data: %s%s%s\n\n", `{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":`, text, `}]}]}}`)
	}))
	t.Cleanup(model.Close)
	return model
}

func roleplayRerollSnapshot(t *testing.T, result *httptest.ResponseRecorder, want int) (out roleplaySession) {
	t.Helper()
	if result.Code != want || json.Unmarshal(result.Body.Bytes(), &out) != nil {
		t.Fatalf("roleplay HTTP %d, want %d: %s", result.Code, want, result.Body)
	}
	return out
}

func roleplayRerollCode(t *testing.T, result *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	var errorBody struct{ Code string }
	if result.Code != status || json.Unmarshal(result.Body.Bytes(), &errorBody) != nil || errorBody.Code != code {
		t.Fatalf("roleplay HTTP %d, want %d %s: %s", result.Code, status, code, result.Body)
	}
}
