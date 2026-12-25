package admin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/testsupport"
	sqltest "folio.local/apps/api/content/internal/testsupport/fixtures"
)

const (
	discoveryTestToken = "test-discovery-token"
	editorTestToken    = "test-editor-token"
)

func opsRequest(h http.Handler, operation, token, email, key, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, opsPrefix+operation, strings.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	if email != "" {
		r.Header.Set("X-Folio-Ops-Email", email)
	}
	if key != "" {
		r.Header.Set("Idempotency-Key", key)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestOpsAuthAndProtocol(t *testing.T) {
	for _, tokens := range [][2]string{{"", editorTestToken}, {discoveryTestToken, ""}, {"same", "same"}, {"bad token", editorTestToken}} {
		if _, err := Handler(nil, tokens[0], tokens[1]); err == nil {
			t.Errorf("accepted invalid configuration %q", tokens)
		}
	}
	h, err := Handler(nil, discoveryTestToken, editorTestToken)
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		operation, token, actor, key, body string
		want                               int
	}{
		{"inventory", "", "", "", "{}", 401},
		{"inventory", editorTestToken, "", "", "{}", 401},
		{"ingest", editorTestToken, "", "", "{}", 401},
		{"released-roleplay", discoveryTestToken, "", "", "{}", 401},
		{"today-releases", discoveryTestToken, "", "", "{}", 401},
		{"today-releases", editorTestToken, "", "", `{"region":"cn"}`, 400},
		{"released-roleplay", editorTestToken, "", "", "{}", 400},
		{"state", discoveryTestToken, "", "", "{}", 401},
		{"preview", discoveryTestToken, "", "", "{}", 401},
		{"bind", discoveryTestToken, "editor@example.test", "bind-1", "{}", 401},
		{"publish", editorTestToken, "", "publish-1", "{}", 400},
		{"withdraw", editorTestToken, "editor@example.test", "", "{}", 400},
		{"save", editorTestToken, "Editor <editor@example.test>", "save-1", "{}", 400},
		{"save", editorTestToken, "editor@example.test", "bad key", "{}", 400},
		{"inventory", discoveryTestToken, "", "", "null", 400},
		{"inventory", discoveryTestToken, "", "", "{} {}", 400},
		{"inventory", discoveryTestToken, "", "", "{\"unexpected\":true}", 400},
		{"inventory", discoveryTestToken, "", "", "{\"oversize\":\"" + strings.Repeat("a", 1<<20) + "\"}", 413},
		{"correct", editorTestToken, "", "", "{}", 404},
	} {
		w := opsRequest(h, test.operation, test.token, test.actor, test.key, test.body)
		var payload map[string]string
		if w.Code != test.want || json.Unmarshal(w.Body.Bytes(), &payload) != nil || payload["error"] == "" || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: got %d %s, want JSON %d", test.operation, w.Code, w.Body.String(), test.want)
		}
	}
	r := httptest.NewRequest(http.MethodGet, opsPrefix+"inventory", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 405 || w.Header().Get("Allow") != "POST" {
		t.Fatalf("GET inventory: %d %s", w.Code, w.Body.String())
	}
}

func TestOpsEpisodeWorkflow(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	h, err := Handler(db, discoveryTestToken, editorTestToken)
	if err != nil {
		t.Fatal(err)
	}
	const actor = "Editor@example.test"
	const otherActor = "another@example.test"
	const keyJSON = `"work":"new-series","chapter":"episode-2"`
	call := func(operation, token, email, key, body string, status int) []byte {
		t.Helper()
		w := opsRequest(h, operation, token, email, key, body)
		if w.Code != status {
			t.Fatalf("%s got status %d, want %d: %s", operation, w.Code, status, w.Body.String())
		}
		return w.Body.Bytes()
	}
	discover := func(operation, body string, status int) []byte {
		t.Helper()
		return call(operation, discoveryTestToken, "", "", body, status)
	}
	editor := func(operation, body string, status int) []byte {
		t.Helper()
		return call(operation, editorTestToken, "", "", body, status)
	}
	mutate := func(operation, key, body string, status int) []byte {
		t.Helper()
		return call(operation, editorTestToken, actor, key, body, status)
	}
	decodeState := func(body []byte) knowledge.OpsEditorialState {
		t.Helper()
		var state knowledge.OpsEditorialState
		if err := json.Unmarshal(body, &state); err != nil {
			t.Fatal(err)
		}
		return state
	}
	r := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("readiness %d %s", w.Code, w.Body.String())
	}
	if got := discover("inventory", "{}", 200); !bytes.Equal(got, []byte("{\"works\":[]}\n")) {
		t.Fatalf("empty inventory: %s", got)
	}
	calendar := `{"source":"bangumi","scope":"calendar","records":[{"record_key":"567:work","external_work_id":"567","region":"und","kind":"work","source_url":"https://bgm.tv/subject/567","payload":{"title":"New series","title_zh":"新作"}}]}`
	episode := `{"source":"bangumi","scope":"episodes:567","records":[{"record_key":"762:episode","external_work_id":"567","episode":2,"region":"und","kind":"episode","source_url":"https://bgm.tv/ep/762","payload":{"title":"第二集"}}]}`
	domestic := `{"source":"bangumi","scope":"episodes:567","records":[{"record_key":"762:schedule:CN","external_work_id":"567","episode":2,"region":"CN","kind":"schedule","source_url":"https://example.test/cn/episode/2","payload":{"status":"aired","aired_at":"2026-01-01T12:00:00.000Z"}}]}`
	discover("ingest", strings.Replace(calendar, "https://", "http://", 1), 400)
	discover("ingest", strings.Replace(episode, "episodes:567", "episodes:6", 1), 400)
	discover("ingest", calendar, 200)
	discover("ingest", calendar, 200)
	discover("ingest", episode, 200)
	var changes int
	if err := db.QueryRow(ctx, sqltest.CountFollowChanges).Scan(&changes); err != nil || changes != 2 {
		t.Fatalf("source idempotency: got %d changes (%v)", changes, err)
	}
	bind := `{"work":"new-series","externalWorkId":"567","title":"来源有中文标题"}`
	if got := mutate("bind", "bind-1", bind, 200); !bytes.Equal(got, []byte("{\"work\":\"new-series\"}\n")) {
		t.Fatalf("bind: %s", got)
	}
	mutate("bind", "bind-1", bind, 200)
	mutate("bind", "bind-2", strings.Replace(bind, "new-series", "duplicate-series", 1), 409)

	firstState := decodeState(editor("state", "{"+keyJSON+"}", 200))
	if !firstState.NeedsReading || firstState.DraftRevision != 0 || firstState.ReleaseRevision != 0 || firstState.Body != nil || firstState.Live {
		t.Fatalf("fresh state: %+v", firstState)
	}
	const draftBody = `{"episode":2,"regions":{"cn":"2026-01-01T12:00:00Z"},"reading":{"introduction":"观看本集","paragraphs":["在这里开始阅读。"]},"editorial":{},"scenes":[{"id":"letter","character":"mira","characterName":"米拉","label":"寄信","prompt":"去哪里寄信？","opening":"信准备好了吗？","disposition":"谨慎","situation":"码头","goal":"寄出信","hesitation":"时间不多","knowledge":[],"evidence":[{"chapter":"episode-2","label":"本集资料","url":"https://bgm.tv/ep/762"}]}]}`
	save := "{" + keyJSON + `,"draftRevision":0,"body":` + draftBody + "}"
	saved := decodeState(mutate("save", "save-1", save, 200))
	if saved.DraftRevision != 1 || saved.Body == nil || saved.Body.Scenes[0].Opening != "信准备好了吗？" {
		t.Fatalf("saved state: %+v", saved)
	}
	mutate("save", "bad-revision", save, 409)
	mutate("save", "save-1", strings.Replace(save, "谨慎", "机警", 1), 409)
	call("save", editorTestToken, otherActor, "save-1", strings.Replace(save, `"draftRevision":0`, `"draftRevision":1`, 1), 200)
	if replay := decodeState(call("save", editorTestToken, strings.ToLower(actor), "save-1", save, 200)); replay.DraftRevision != 1 {
		t.Fatalf("receipt replay: %+v", replay)
	}
	preview := "{" + keyJSON + `,"draftRevision":1`
	if got := editor("preview", preview+"}", 200); !bytes.Contains(got, []byte("信准备好了吗？")) || !bytes.Contains(got, []byte("观看本集")) {
		t.Fatalf("preview opening or introduction missing: %s", got)
	}
	t.Setenv("EDITOR_ROLEPLAY_MODEL_BASE_URL", "")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_MODEL", "")
	question := preview + `,"sceneId":"letter","question":"这封信送去哪里？"}`
	editor("preview", question, 503)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct{ Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || r.URL.Path != "/v1/chat/completions" ||
			len(body.Messages) != 2 || !strings.Contains(body.Messages[0].Content, "米拉") ||
			!strings.Contains(body.Messages[1].Content, "这封信送去哪里？") {
			t.Errorf("unexpected provider request: %s %+v", r.URL.Path, body)
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"content":"先去码头。"},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()
	t.Setenv("EDITOR_ROLEPLAY_MODEL_BASE_URL", model.URL+"/v1")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_MODEL", "fixture")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_API", "chat-completions")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_ALLOW_PRIVATE_HTTP", "1")
	if got := editor("preview", question, 200); !bytes.Contains(got, []byte("先去码头。")) {
		t.Fatalf("configured provider answer missing: %s", got)
	}

	t.Run("private draft preview receipt", func(t *testing.T) {
		agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/internal/inference/v1/stream" || r.Header.Get("Authorization") != "Bearer "+strings.Repeat("x", 32) {
				t.Error("wrong private route")
				w.WriteHeader(401)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, `data: {"delta":"先去码头。"}

data: {"receipt":{"status":200,"resolved":"fixture","usage":{"total_tokens":8},"outcome":"ok"}}

`)
		}))
		defer agent.Close()
		t.Setenv("CONTENT_AI_MODE", "agent")
		t.Setenv("FOLIO_AGENT_TOKEN", strings.Repeat("x", 32))
		t.Setenv("FOLIO_AGENT_REVISION", "test-v1")
		t.Setenv("FOLIO_AGENT_URL", agent.URL)
		editor("preview", question, 200)
		var count int
		if err := db.QueryRow(ctx, sqltest.CountAgentPreviews).Scan(&count); err != nil || count != 1 {
			t.Fatalf("missing preview receipt: %d %v", count, err)
		}
	})
	publish := "{" + keyJSON + `,"draftRevision":1,"releaseRevision":0}`
	mutate("publish", "publish-1", publish, 422)
	discover("ingest", strings.Replace(domestic, "2026-01-01", "2026-01-02", 1), 200)
	mutate("publish", "publish-1", publish, 422)
	discover("ingest", domestic, 200)
	discover("ingest", domestic, 200)
	discover("ingest", `{"source":"bangumi","scope":"episodes:567","records":[]}`, 200)

	publishedStatuses := make(chan int, 2)
	for _, key := range []string{"first-publish", "competing-publish"} {
		go func() {
			publishedStatuses <- opsRequest(h, "publish", editorTestToken, actor, key, publish).Code
		}()
	}
	first, second := <-publishedStatuses, <-publishedStatuses
	if (first != 200 || second != 409) && (first != 409 || second != 200) {
		t.Fatalf("competing publications: %d %d", first, second)
	}
	var sources int
	if err := db.QueryRow(ctx, sqltest.CountNewSeriesSources).Scan(&sources); err != nil || sources != 3 {
		t.Fatalf("partial source ingest deleted records: %d (%v)", sources, err)
	}
	var source string
	if err := db.QueryRow(ctx, sqltest.ReadNewSeriesSourceURL).Scan(&source); err != nil || source != "https://example.test/cn/episode/2" {
		t.Fatalf("release proof: %q (%v)", source, err)
	}
	if err := db.QueryRow(ctx, sqltest.CountFollowChanges).Scan(&changes); err != nil || changes != 4 {
		t.Fatalf("source history changed on replay: %d (%v)", changes, err)
	}
	checkToday := func(want bool) {
		t.Helper()
		var rows []struct{ WorkSlug, ChapterSlug string }
		raw := editor("today-releases", "{}", 200)
		if json.Unmarshal(raw, &rows) != nil || rows == nil {
			t.Fatalf("invalid release list %s", raw)
		}
		n := 0
		for _, row := range rows {
			if row.WorkSlug == "new-series" && row.ChapterSlug == "episode-2" {
				n++
			}
		}
		if (want && n != 1) || (!want && n != 0) {
			t.Fatalf("incorrect live listing %s", raw)
		}
	}
	checkToday(true)
	editor("released-roleplay", "{"+keyJSON+"}", 200)
	published := decodeState(editor("state", "{"+keyJSON+"}", 200))
	if !published.Live || published.ReleaseRevision != 1 || published.ReleasedDraftRevision == nil || *published.ReleasedDraftRevision != 1 {
		t.Fatalf("published state: %+v", published)
	}
	stale := strings.Replace(publish, `"draftRevision":1`, `"draftRevision":2`, 1)
	mutate("publish", "stale", stale, 409)
	correction := strings.ReplaceAll(save, "谨慎", "果断")
	correction = strings.Replace(correction, `"draftRevision":0`, `"draftRevision":1`, 1)
	mutate("save", "save-2", correction, 200)
	correct := "{" + keyJSON + `,"draftRevision":2,"releaseRevision":1}`
	withdraw := "{" + keyJSON + `,"releaseRevision":2}`
	mutate("publish", "correct-1", correct, 200)
	checkToday(true)
	mutate("withdraw", "withdraw-1", withdraw, 200)
	checkToday(false)
	editor("released-roleplay", "{"+keyJSON+"}", 404)
	if replay := decodeState(mutate("publish", "correct-1", correct, 200)); !replay.Live || replay.ReleaseRevision != 2 {
		t.Fatalf("correction response did not replay: %+v", replay)
	}
	mutate("withdraw", "withdraw-1", withdraw, 200)
	mutate("withdraw", "withdraw-again", "{"+keyJSON+`,"releaseRevision":3}`, 409)
	latest := decodeState(editor("state", "{"+keyJSON+"}", 200))
	if latest.Live || latest.DraftRevision != 2 || latest.ReleaseRevision != 3 || latest.Body == nil {
		t.Fatalf("withdrawn state: %+v", latest)
	}
	var inventory knowledge.OpsInventory
	if err := json.Unmarshal(discover("inventory", "{}", 200), &inventory); err != nil {
		t.Fatal(err)
	}
	if len(inventory.Works) != 1 || inventory.Works[0].Title != "新作" || len(inventory.Works[0].Episodes) != 1 {
		t.Fatalf("inventory: %+v", inventory)
	}
	item := inventory.Works[0].Episodes[0]
	if item.Live || !item.Withdrawn || item.Episode != 2 || item.Revision != 3 || item.AiredAt == nil || item.HasCatalogueCopy {
		t.Fatalf("withdrawn inventory episode: %+v", item)
	}

	// Concurrent retries share one receipt and therefore one result.
	concurrentSave := strings.Replace(correction, `"draftRevision":1`, `"draftRevision":2`, 1)
	concurrentSave = strings.Replace(concurrentSave, "果断", "坚决", 1)
	var pending sync.WaitGroup
	for range 4 {
		pending.Go(func() {
			w := opsRequest(h, "save", editorTestToken, actor, "concurrent", concurrentSave)
			var response knowledge.OpsEditorialState
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || response.DraftRevision != 3 {
				t.Errorf("concurrent save: %d %s", w.Code, w.Body.String())
			}
		})
	}
	pending.Wait()
}

func TestOpsLegacyBinding(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, sqltest.UseOriginalBebopSource); err != nil {
		t.Fatal(err)
	}
	if err := knowledge.Sweep(ctx, db, "bebop-tv-guide", true, false); err != nil {
		t.Fatal(err)
	}
	const work = "cowboy-bebop-tv"
	if _, err := db.Exec(ctx, sqltest.RemoveBangumiSources, work); err != nil {
		t.Fatal(err)
	}
	h, err := Handler(db, discoveryTestToken, editorTestToken)
	if err != nil {
		t.Fatal(err)
	}
	inventory := func(external string) {
		t.Helper()
		w := opsRequest(h, "inventory", discoveryTestToken, "", "", "{}")
		var inventory knowledge.OpsInventory
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &inventory) != nil || len(inventory.Works) != 1 {
			t.Fatalf("legacy inventory: %d %s", w.Code, w.Body.String())
		}
		item := inventory.Works[0]
		if item.Work != work || !item.Active || len(item.Episodes) == 0 || !item.Episodes[0].HasCatalogueCopy ||
			item.Episodes[0].Chapter != "asteroid-blues" || item.Episodes[0].Live ||
			(external == "" && item.ExternalWorkID != nil) ||
			(external != "" && (item.ExternalWorkID == nil || *item.ExternalWorkID != external)) {
			t.Fatalf("legacy inventory entry (%q): %+v", external, item)
		}
	}
	inventory("")
	const body = `{"work":"cowboy-bebop-tv","externalWorkId":"563","title":"星际牛仔"}`
	actor := "editor@example.test"
	if w := opsRequest(h, "bind", editorTestToken, actor, "missing-source", body); w.Code != 422 {
		t.Fatalf("missing evidence binding: %d %s", w.Code, w.Body.String())
	}
	const ingest = `{"source":"bangumi","scope":"episodes:563","records":[{"record_key":"563:work","external_work_id":"563","region":"und","kind":"work","source_url":"https://bgm.tv/subject/563","payload":{"title_zh":"星际牛仔"}}]}`
	if w := opsRequest(h, "ingest", discoveryTestToken, "", "", ingest); w.Code != 200 {
		t.Fatalf("source ingest: %d %s", w.Code, w.Body.String())
	}
	if _, err := db.Exec(ctx, sqltest.AddConflictingBangumiSource, work); err != nil {
		t.Fatal(err)
	}
	inventory("99")
	if w := opsRequest(h, "bind", editorTestToken, actor, "contradiction", body); w.Code != 409 {
		t.Fatalf("contradictory evidence binding: %d %s", w.Code, w.Body.String())
	}
	if _, err := db.Exec(ctx, sqltest.DeleteConflictingBangumiSource); err != nil {
		t.Fatal(err)
	}
	if w := opsRequest(h, "bind", editorTestToken, actor, "missing-source", body); w.Code != 200 {
		t.Fatalf("existing unbound catalogue binding: %d %s", w.Code, w.Body.String())
	}
	inventory("563")
	var legacyID string
	if err := db.QueryRow(ctx, sqltest.ReadEditorialLegacyID, work).Scan(&legacyID); err != nil || legacyID == "" {
		t.Fatalf("legacy catalogue ID: %q (%v)", legacyID, err)
	}
	for chapter, reading := range map[string]bool{"asteroid-blues": false, "episode-100": true} {
		w := opsRequest(h, "state", editorTestToken, "", "", fmt.Sprintf(`{"work":%q,"chapter":%q}`, work, chapter))
		var state knowledge.OpsEditorialState
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &state) != nil || state.NeedsReading != reading {
			t.Errorf("catalogue state %q: %d %s", chapter, w.Code, w.Body.String())
		}
	}
}
