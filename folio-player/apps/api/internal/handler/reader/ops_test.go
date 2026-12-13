package reader

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	q "anime-agent/api/internal/repository/queries/reader"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
)

func opsCall(t *testing.T, r *gin.Engine, method, path, auth, body string, want int) string {
	t.Helper()
	req := httptest.NewRequest(method, "/api/internal/ops/"+path, strings.NewReader(body))
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != want || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("%s got %d want %d: %s", path, w.Code, want, w.Body)
	}
	return w.Body.String()
}

func TestOpsAuthAndPreview(t *testing.T) {
	r := gin.New()
	service{}.opsRoutes(r) // no reader database
	for _, tc := range []struct{ method, path, env, other string }{
		{"POST", "roleplay-preview", "FOLIO_PREVIEW_TOKEN", "pack-metrics"},
		{"GET", "pack-metrics", "PLAYER_METRICS_TOKEN", "roleplay-preview"},
	} {
		t.Setenv(tc.env, "  ")
		opsCall(t, r, tc.method, tc.path, "", "", 503)
		t.Setenv(tc.env, tc.path)

		for _, bad := range []string{"", "Basic " + tc.path, "Bearer wrong", "Bearer " + tc.other} {
			opsCall(t, r, tc.method, tc.path, bad, "", 401)
		}
	}
	work, chapter, scene, _, calls := roleplayFixture(t)
	send := func(locale, action, text string, n, want int) string {
		turns := make([]gin.H, n)
		for i := range turns {
			turns[i] = gin.H{"action": action, "text": text}
		}
		body, _ := json.Marshal(gin.H{"workSlug": work, "chapterSlug": chapter, "sceneId": scene.ID, "locale": locale, "turns": turns})
		return opsCall(t, r, "POST", "roleplay-preview", "Bearer roleplay-preview", string(body), want)
	}
	for _, text := range []string{"", "  ", strings.Repeat("字", 601), "退出角色"} {
		send("zh-CN", "speak", text, 1, 400)
	}
	send("en", "verify", "hello", 1, 400)
	send("ja", "speak", "hello", 1, 400)
	send("en", "speak", "hello", 0, 400)
	send("en", "speak", "hello", 2, 400)
	for locale, text := range map[string]string{"zh-CN": strings.Repeat("字", 600), "en": "?"} {
		if got := send(locale, "speak", text, 1, 200); got != `{"session":{"state":{"turns":[{"answer":"我怕你一开口，我就走不了了。"}]}}}` {
			t.Fatal(got)
		}
	}
	if calls.Load() != 2 {
		t.Fatal(calls.Load())
	}
}

func packTrial(t *testing.T, a explorationTestAPI) (trialClient, func(int64, int64, int64)) {
	t.Helper()
	t.Setenv("FOLIO_ANALYTICS_ENV", "test")
	t.Setenv("PLAYER_METRICS_TOKEN", "metrics")
	client := trialClient{api: a}
	pack, visitor := eventID(), eventID()
	land := func(key, anon string) {
		client.call(t, "POST", "analytics", visitEvent{ID: eventID(), Anonymous: anon, Session: eventID(), Name: "page_view", Page: "work", Work: "tidepost", Content: "tidepost", Source: "direct", Medium: "direct", Device: "mobile", Consent: time.Now(), Pack: key}, 204)
	}
	land("bad", visitor)
	if got := opsCall(t, a.router, "GET", "pack-metrics", "Bearer metrics", "", 200); got != `{"rows":[]}` {
		t.Fatal(got)
	}
	land(pack, visitor)
	land(pack, visitor)
	land(pack, eventID())
	client.packVisit = pack + "/" + visitor
	check := func(first, second, claimed int64) {
		t.Helper()
		raw := opsCall(t, a.router, "GET", "pack-metrics", "Bearer metrics", "", 200)
		var out struct{ Rows []packRow }
		if json.Unmarshal([]byte(raw), &out) != nil || len(out.Rows) != 1 {
			t.Fatal(raw)
		}
		row := out.Rows[0]
		if row.Pack != pack || row.Clicks != 2 || row.First != first || row.Second != second || row.Claimed != claimed || row.SyncedAt.IsZero() ||
			row.Clicks < row.First || row.First < row.Second || row.Second < row.Claimed {
			t.Fatal(raw)
		}
	}
	check(0, 0, 0)
	return client, check
}

func TestPackEarlyClaim(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	client, check := packTrial(t, a)
	g := client.issue(t)
	// An accepted turn and a retry after failure do not make two completed answers.
	in := exploreInput{ID: eventID(), Question: "渡口在哪里？"}
	g.call(t, "POST", "exploration/tidepost", in, 200)
	a.exec(t, fixture.FailGuestTurn, in.ID)
	in.ID = eventID()
	g.call(t, "POST", "exploration/tidepost", in, 200)
	check(1, 0, 0)
	code, hash, err := generateCode()
	if err != nil {
		t.Fatal(err)
	}
	const email = "runtime-fixture@example.invalid"
	a.exec(t, q.IssueCode, email, hash)
	g.call(t, "POST", "verify", map[string]string{"email": email, "code": code}, 200)
	guestCounts(t, a, 0)
	check(1, 0, 0)
}

func TestPublishedPreviewScene(t *testing.T) {
	raw := []byte(`{"scene":{"slug":"road","chapter_slug":"chapter","text":"落雨了。"},"scene_cast":[{"slug":"a","name":"甲","role":"旅人"},{"slug":"b","name":"乙"}]}`)
	scene, err := publishedPreviewScene(raw, "chapter", "road")
	if err != nil || scene.Character != "a" || scene.Situation != "落雨了。" || scene.Disposition != "旅人" {
		t.Fatal(scene, err)
	}
	for _, tc := range []struct {
		data        []byte
		chapter, id string
	}{{raw, "other", "road"}, {raw, "chapter", "other"}, {nil, "chapter", "road"}, {[]byte(`{"scene":{"slug":"road","chapter_slug":"chapter","text":"雨"}}`), "chapter", "road"}} {
		if _, err := publishedPreviewScene(tc.data, tc.chapter, tc.id); err == nil {
			t.Fatal("unexpected preview")
		}
	}
}
