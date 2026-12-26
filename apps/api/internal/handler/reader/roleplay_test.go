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

	"folio.local/apps/agent/roleplay"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/testsupport"
	"folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestRoleplayWatchAndPrivateSession(t *testing.T) {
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
	owner := newReader("roleplay-owner@example.invalid")
	other := newReader("roleplay-other@example.invalid")
	work, chapter, scene, revision, modelCalls := roleplayFixture(t)
	router := gin.New()
	Routes(router, db)
	path := "/api/v1/reader/roleplay/" + work + "/" + chapter
	request := func(who readerIdentity, method, suffix string, body any, want int) []byte {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, path+suffix, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+who.token)
		req.Header.Set("X-Reader-ID", who.id)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s %s status %d, want %d: %s", method, suffix, res.Code, want, res.Body)
		}
		return res.Body.Bytes()
	}
	snapshot := func(raw []byte) (out roleplaySession) {
		t.Helper()
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	status := request(readerIdentity{}, "GET", "/status", nil, 200)
	if !bytes.Contains(status, []byte("末班站台")) || bytes.Contains(status, []byte("清晨")) ||
		bytes.Contains(status, []byte("character")) || bytes.Contains(status, []byte("opening")) {
		t.Fatalf("unsafe status: %s", status)
	}
	preview := request(readerIdentity{}, "GET", "/status?preview=1&scene="+scene.ID+"&character="+scene.Character, nil, 200)
	if !bytes.Contains(preview, []byte(scene.Opening)) || bytes.Contains(preview, []byte(scene.Goal)) || bytes.Contains(preview, []byte("knowledge")) || bytes.Contains(preview, []byte("editorial")) {
		t.Fatalf("unsafe preview: %s", preview)
	}
	if raw := request(readerIdentity{}, "GET", "/status?preview=1&scene=other", nil, 200); bytes.Contains(raw, []byte("preview")) {
		t.Fatal(string(raw))
	}
	request(readerIdentity{}, "GET", "/status?preview=1&scene=a&scene=b", nil, 400)
	for _, character := range []string{scene.Character, "someone-else"} {
		var public map[string]any
		raw := request(readerIdentity{}, "GET", "/status?character="+character, nil, 200)
		if err := json.Unmarshal(raw, &public); err != nil || len(public) != 5 ||
			public["characterAvailable"] != (character == scene.Character) {
			t.Fatalf("unexpected public character status: %s (%v)", raw, err)
		}
	}
	request(readerIdentity{}, "GET", "/status?character=sister&character=someone-else", nil, 400)
	request(readerIdentity{}, "GET", "/status?characters=sister&character=sister", nil, 400)
	request(readerIdentity{}, "GET", "/status?characters=sister,", nil, 400)
	request(readerIdentity{}, "GET", "/status?characters="+strings.Repeat("person,", 100)+"sister", nil, 400)
	matches := request(readerIdentity{}, "GET", "/status?characters=other,sister,sister", nil, 200)
	if !bytes.Contains(matches, []byte(`"characters":["sister"]`)) || bytes.Contains(matches, []byte(scene.Opening)) {
		t.Fatalf("unexpected character matches: %s", matches)
	}
	if raw := request(readerIdentity{}, "GET", "/status?characters=other", nil, 200); !bytes.Contains(raw, []byte(`"characters":[]`)) {
		t.Fatalf("disclosed unrequested character: %s", raw)
	}
	locked := request(owner, "GET", "", nil, 200)
	if bytes.Contains(locked, []byte("编辑解读")) || bytes.Contains(locked, []byte(scene.Prompt)) ||
		bytes.Contains(locked, []byte("opening")) {
		t.Fatalf("unconfirmed reader received the locked session: %s", locked)
	}
	id := eventID()
	startInput := map[string]any{"id": id, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity}
	request(owner, "POST", "/sessions", startInput, 403)
	request(owner, "POST", "/confirm", map[string]bool{"watched": false}, 400)
	staleConfirmation := request(owner, "POST", "/confirm", map[string]any{"watched": true, "expectedRevision": 2}, 409)
	if !bytes.Contains(staleConfirmation, []byte(`"code":"revision_changed"`)) {
		t.Fatalf("unexpected stale confirmation: %s", staleConfirmation)
	}
	wrongEpisode := request(owner, "POST", "/confirm", map[string]any{"watched": true, "expectedRevision": 1, "expectedEpisode": 5}, 409)
	if !bytes.Contains(wrongEpisode, []byte(`"code":"revision_changed"`)) {
		t.Fatalf("unexpected wrong episode confirmation: %s", wrongEpisode)
	}
	var stillLocked roleplayEpisode
	if err := json.Unmarshal(request(owner, "GET", "", nil, 200), &stillLocked); err != nil || stillLocked.Watched {
		t.Fatalf("stale confirmation recorded a watch: %+v (%v)", stillLocked, err)
	}
	confirmed := request(owner, "POST", "/confirm", map[string]any{"watched": true, "expectedRevision": 1, "expectedEpisode": 4}, 200)
	if !bytes.Contains(confirmed, []byte("编辑解读")) || !bytes.Contains(confirmed, []byte(scene.Prompt)) {
		t.Fatalf("confirmed projection missing: %s", confirmed)
	}
	for _, raw := range [][]byte{confirmed, request(owner, "GET", "", nil, 200)} {
		var viewed roleplayEpisode
		if err := json.Unmarshal(raw, &viewed); err != nil || len(viewed.Entries) != 1 || viewed.Entries[0].Opening != scene.Opening {
			t.Fatalf("watched episode missing opening: %s (%v)", raw, err)
		}
	}
	startInput["expectedRevision"] = 2
	staleStart := request(owner, "POST", "/sessions", startInput, 409)
	if !bytes.Contains(staleStart, []byte(`"code":"revision_changed"`)) {
		t.Fatalf("unexpected stale session response: %s", staleStart)
	}
	startInput["expectedRevision"] = 1
	startInput["expectedCharacter"] = "someone-else"
	wrongCharacter := request(owner, "POST", "/sessions", startInput, 409)
	if !bytes.Contains(wrongCharacter, []byte(`"code":"revision_changed"`)) {
		t.Fatalf("unexpected wrong character response: %s", wrongCharacter)
	}
	request(owner, "GET", "/sessions/"+id, nil, 404)
	startInput["expectedCharacter"] = scene.Character
	session := snapshot(request(owner, "POST", "/sessions", startInput, 200))
	if session.ID != id || session.Revision != 1 || session.Entry == nil || session.Entry.ReaderIdentity != "弟弟" ||
		session.Entry.MoodPortraits[roleplay.MoodGuarded] != scene.MoodPortraits[roleplay.MoodGuarded] {
		t.Fatalf("scene not bound: %+v", session)
	}
	if len(session.Evidence) != 1 || session.Evidence[0].Label != "门前镜头" || len(session.State.Turns) != 0 {
		t.Fatalf("opening the read-only aside must not add a turn: %+v", session)
	}
	request(other, "GET", "/sessions/"+id, nil, 404)
	request(other, "POST", "/sessions/"+id, roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "你好"}, 404)
	first := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: scene.Prompt, Recommended: true}
	for i := 0; i < 2; i++ {
		res := snapshot(request(owner, "POST", "/sessions/"+id, first, 200))
		if len(res.State.Turns) != 1 || res.State.Turns[0].Answer != "我怕你一开口，我就走不了了。" ||
			res.State.Turns[0].Mood != roleplay.MoodGuarded || res.State.Turns[0].Stage != roleplay.StageGuarded ||
			res.State.Turns[0].Cue != "手指扣住门把" {
			t.Fatalf("retry duplicated or lost dialogue: %+v", res.State)
		}
	}
	if calls := modelCalls.Load(); calls != 1 {
		t.Fatalf("retry made %d model calls", calls)
	}
	var usage int
	if err := db.QueryRow(ctx, fixtures.CountRoleplayUsage, owner.id).Scan(&usage); err != nil || usage != 1 {
		t.Fatalf("replay produced %d debit entries: %v", usage, err)
	}
	res := snapshot(request(owner, "POST", "/sessions/"+id,
		roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "给我看依据"}, 200))
	if res.State.Mode != roleplay.Acting || len(res.State.Turns) != 2 || res.State.Turns[1].Answer == "" ||
		res.State.Turns[1].Stage != roleplay.StageWavering || res.State.Turns[1].Cue != "" || modelCalls.Load() != 2 {
		t.Fatalf("question did not reach the actor: %+v", res)
	}
	request(owner, "POST", "/sessions/"+id, roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "继续"}, 200)
	assertResume := func(want bool) {
		t.Helper()
		var episode roleplayEpisode
		if err := json.Unmarshal(request(owner, "GET", "", nil, 200), &episode); err != nil ||
			len(episode.Sessions) != 1 || episode.Sessions[0].ID != id || episode.Sessions[0].Resumable != want {
			t.Fatalf("expected resume=%t, sessions=%+v err=%v", want, episode.Sessions, err)
		}
	}
	assertResume(true)
	request(owner, "POST", "/sessions/"+id, roleplay.Input{ID: eventID(), Action: roleplay.Exit}, 200)
	assertResume(false)
	revision.Store(2)
	if previous := snapshot(request(owner, "GET", "/sessions/"+id, nil, 200)); !previous.RevisionChanged || previous.Opening != "" || len(previous.Evidence) != 0 {
		t.Fatalf("corrected scene still showed old setup: %+v", previous)
	}
	newID := eventID()
	startInput["id"] = newID
	request(owner, "POST", "/sessions", startInput, 409)
	delete(startInput, "expectedRevision")
	delete(startInput, "expectedCharacter")
	newRoom := snapshot(request(owner, "POST", "/sessions", startInput, 200))
	if newRoom.Revision != 2 || len(newRoom.State.Turns) != 0 {
		t.Fatalf("new revision reused previous dialogue: %+v", newRoom)
	}
	request(owner, "POST", "/sessions/"+newID,
		roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "正在撤回的修订"}, 404)
	unpublished := snapshot(request(owner, "GET", "/sessions/"+newID, nil, 200))
	if !unpublished.RevisionChanged || len(unpublished.State.Turns) != 0 ||
		db.QueryRow(ctx, fixtures.CountRoleplayUsage, owner.id).Scan(&usage) != nil || usage != 3 {
		t.Fatalf("withdrawal in flight kept a reply or debit: session=%+v usage=%d", unpublished, usage)
	}
	retired := snapshot(request(owner, "GET", "/sessions/"+id, nil, 200))
	if !retired.RevisionChanged || retired.Opening != "" || retired.Entry != nil || len(retired.State.Turns) != 4 ||
		retired.State.Turns[3].Action != roleplay.Exit {
		t.Fatalf("withdrawal lost history or retained material: %+v", retired)
	}
	request(owner, "POST", "/sessions/"+id, roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "后来怎样"}, 404)
	if modelCalls.Load() != 4 {
		t.Fatal("withdrawn scene generated another reply")
	}
}

func TestRoleplayLegacySessionContinuesWithOneCharge(t *testing.T) {
	a := newExplorationTestAPI(t, false)
	work, chapter, scene, _, calls := roleplayFixture(t)
	a.exec(t, q.ConfirmEpisodeWatched, a.reader, work, chapter)
	for i, mode := range []roleplay.Mode{"checking", "analysis"} {
		room := eventID()
		a.exec(t, q.CreateRoleplaySession, a.reader, work, chapter, room, scene.ID, 1)
		a.exec(t, q.SaveRoleplayTurn, a.reader, work, chapter, room, roleplay.State{Mode: mode})
		path := "roleplay/" + work + "/" + chapter + "/sessions/" + room
		previous := roleplaySnapshot(t, a.readerRequest("GET", path, nil), 200)
		if previous.State.Mode != roleplay.Acting {
			t.Fatalf("%s: old session still paused", mode)
		}
		input := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "这是原作台词吗？"}
		for range 2 {
			reply := roleplaySnapshot(t, a.readerRequest("POST", path, input), 200)
			if reply.State.Mode != roleplay.Acting || len(reply.State.Turns) != 1 || reply.State.Turns[0].Answer == "" || !reply.RerollAvailable {
				t.Fatalf("%s: session did not continue: %+v", mode, reply)
			}
		}
		var usage int
		if err := a.db.QueryRow(a.ctx, fixtures.CountRoleplayUsage, a.reader).Scan(&usage); err != nil || usage != i+1 || int(calls.Load()) != i+1 {
			t.Fatalf("%s: calls=%d debits=%d err=%v", mode, calls.Load(), usage, err)
		}
	}
}

func TestScheduledRoleplayHidesCharacters(t *testing.T) {
	content := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(roleplay.Publication{Work: "pilot", Chapter: "episode-2", Episode: 2, Revision: 1,
			Regions: map[string]time.Time{"cn": time.Now().Add(time.Hour)},
			Scenes:  []roleplay.Scene{{ID: "parlor", Character: "sister"}}})
	}))
	t.Cleanup(content.Close)
	t.Setenv("ROLEPLAY_CONTENT_API_URL", content.URL)
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "test-roleplay-publication")
	router := gin.New()
	Routes(router, nil)
	for query, want := range map[string]string{"character=sister": `"characterAvailable":false`, "characters=sister": `"characters":[]`} {
		res := httptest.NewRecorder()
		router.ServeHTTP(res, httptest.NewRequest("GET", "/api/v1/reader/roleplay/pilot/episode-2/status?"+query, nil))
		if res.Code != 200 || !strings.Contains(res.Body.String(), want) || !strings.Contains(res.Body.String(), `"status":"scheduled"`) {
			t.Fatalf("scheduled roleplay advertised a character: %s", res.Body)
		}
	}
}

func roleplayFixture(t *testing.T) (string, string, roleplay.Scene, *atomic.Int64, *atomic.Int32) {
	t.Helper()
	const work = "test-serial"
	const chapter = "chapter-four"
	scene := roleplay.Scene{ID: "early-door", Character: "sister", CharacterName: "姐姐", ReaderIdentity: "弟弟",
		MoodPortraits: map[roleplay.Mood]string{roleplay.MoodGuarded: "/i/" + strings.Repeat("a", 64)},
		UnlockTurns:   5,
		Label:         "清晨", Prompt: "你为什么没叫醒我？", Opening: "她把手留在门把上。", Goal: "悄悄离开",
		Knowledge: []roleplay.Knowledge{{Kind: "witnessed", Text: "她把鞋提到门外"}},
		Evidence: []roleplay.Evidence{{Label: "门前镜头", Chapter: chapter, URL: "#front-door"},
			{Label: "future episode evidence", Chapter: "chapter-five", URL: "#future"}}}
	start := time.Now().UTC().Add(-time.Hour)
	var withdrawn atomic.Bool
	var revision atomic.Int64
	revision.Store(1)
	content := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if withdrawn.Load() || req.URL.Path != "/api/v1/knowledge/worlds/"+work+"/episodes/"+chapter+"/roleplay" ||
			req.Header.Get("Authorization") != "Bearer test-roleplay-publication" {
			http.NotFound(w, req)
			return
		}
		err := json.NewEncoder(w).Encode(roleplay.Publication{Work: work, Chapter: chapter, Title: "末班站台", Episode: 4,
			Revision: revision.Load(), Regions: map[string]time.Time{"cn": start}, Scenes: []roleplay.Scene{scene},
			Editorial: roleplay.Editorial{Commentary: []roleplay.Commentary{{Text: "编辑解读"}}}})
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(content.Close)
	t.Setenv("CONTENT_API_URL", content.URL)
	t.Setenv("CONTENT_ROLEPLAY_TOKEN", "test-roleplay-publication")
	var modelCalls atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		modelCalls.Add(1)
		var in struct {
			Input []struct{ Content string }
		}
		if r.URL.Path != "/responses" || json.NewDecoder(r.Body).Decode(&in) != nil || len(in.Input) != 2 {
			t.Error("unexpected roleplay model request")
			http.Error(w, "invalid model request", http.StatusBadRequest)
			return
		}
		material := in.Input[0].Content + in.Input[1].Content
		if strings.Contains(material, "future episode evidence") || strings.Contains(material, "编辑解读") {
			t.Errorf("editorial content passed to actor: %s", material)
		}
		if !strings.Contains(material, "悄悄离开") || !strings.Contains(material, "弟弟") {
			t.Errorf("missing character or identity: %s", material)
		}
		if strings.Contains(material, "正在撤回的修订") {
			withdrawn.Store(true)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: "+`{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"{\"mood\":\"guarded\",\"cue\":\"手指扣住门把\",\"line\":\"我怕你一开口，我就走不了了。\"}"}]}]}}`+"\n\n")
	}))
	t.Cleanup(model.Close)
	t.Setenv("EXPLORATION_MODEL_BASE_URL", model.URL)
	t.Setenv("EXPLORATION_MODEL_MODEL", "fixture")
	t.Setenv("EXPLORATION_MODEL_API", "responses")
	return work, chapter, scene, &revision, &modelCalls
}
