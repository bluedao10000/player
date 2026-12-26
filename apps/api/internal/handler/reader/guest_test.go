package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/internal/repository/database"
	q "folio.local/apps/api/internal/repository/queries/reader"
	fixture "folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

type trialClient struct {
	api                 explorationTestAPI
	id, token, ip, pack string
}

func (g trialClient) call(t *testing.T, method, path string, body any, want int) []byte {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(method, "/api/v1/reader/"+path, bytes.NewReader(raw))
	req.Header.Set("X-Guest-Token", g.token)
	req.Header.Set("X-Guest-IP", g.ip)
	if g.pack != "" {
		req.Header.Set("X-Pack-Visit", g.pack)
	}
	req.Header.Set("X-Reader-ID", g.id)
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	g.api.router.ServeHTTP(res, req)
	if res.Code != want {
		t.Fatalf("%s %s: got %d want %d: %s", method, path, res.Code, want, res.Body)
	}
	if (want == 429 || want == 503) && !bytes.Contains(res.Body.Bytes(), []byte("guest_trial_unavailable")) {
		t.Fatal(res.Body)
	}
	return res.Body.Bytes()
}

func (g trialClient) issue(t *testing.T) trialClient {
	t.Helper()
	var issued struct{ ID, Token string }
	raw := g.call(t, "POST", "guest/session", nil, 200)
	if err := json.Unmarshal(raw, &issued); err != nil || !uuid4.MatchString(issued.ID) || len(issued.Token) != 64 {
		t.Fatalf("invalid guest response: %v", err)
	}
	g.id, g.token = issued.ID, issued.Token
	return g
}

func guestCounts(t *testing.T, a explorationTestAPI, want int) {
	t.Helper()
	var identities, sessions, credits, daily, periods int
	err := a.db.QueryRow(a.ctx, fixture.GuestCounts).Scan(&identities, &sessions, &credits, &daily, &periods)
	if err != nil || identities != want || sessions != want || credits+daily+periods != 0 {
		t.Fatalf("guests=%d sessions=%d credits=%d daily=%d periods=%d err=%v", identities, sessions, credits, daily, periods, err)
	}
}

func TestGuestTrialUpgrade(t *testing.T) {
	ensureReaderAppRole(t)
	a := newExplorationTestAPI(t, false)
	a.exec(t, fixture.RemoveGuestTrialMigration)
	upgraded, err := database.Open(a.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var ok bool
	if err := upgraded.QueryRow(a.ctx, fixture.GuestUpgradePermissions, a.reader).Scan(&ok); err != nil || !ok {
		t.Fatalf("guest migration privileges: %v %v", ok, err)
	}
	a.exec(t, fixture.ReaderSessionPermissions)
	config := a.db.Config()
	config.ConnConfig.RuntimeParams["role"] = "reader_app"
	restricted, err := pgxpool.NewWithConfig(a.ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer restricted.Close()
	router := gin.New()
	Routes(router, restricted)
	g := trialClient{api: explorationTestAPI{router: router}}.issue(t)
	if err := restricted.QueryRow(a.ctx, q.ClaimGuestTrial, tokenDigest(g.token), g.id).Scan(&ok); err != nil || ok {
		t.Fatal("guest target", err)
	}
	another := trialClient{api: g.api}.issue(t)
	if err := restricted.QueryRow(a.ctx, q.ClaimGuestTrial, tokenDigest(another.token), a.reader).Scan(&ok); err != nil || !ok {
		t.Fatal("restricted claim", err)
	}
	if _, err := a.db.Exec(a.ctx, q.BindEmail, g.id, "bad@example.invalid"); err == nil {
		t.Fatal("guest acquired email")
	}
	a.exec(t, q.CreateSession, tokenDigest(g.token), g.id)
	fake := a
	fake.token = g.token
	exploreTestResponse(t, fake.readerRequest("GET", "state", nil), 401)
	a.exec(t, fixture.ExpireGuest, g.id)
	g.call(t, "GET", "exploration/tidepost", nil, 401)
	if err := a.db.QueryRow(a.ctx, q.ClaimGuestTrial, tokenDigest(g.token), a.reader).Scan(&ok); err != nil || ok {
		t.Fatal("expired claim", err)
	}
}

func TestGuestTrialMixedAndClaim(t *testing.T) {
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	a := newExplorationTestAPI(t, true)
	work, chapter, scene, _, calls := roleplayFixture(t)
	role := "roleplay/" + work + "/" + chapter
	const chat = "exploration/tidepost"
	empty := trialClient{api: a}
	empty.call(t, "GET", role+"/status", nil, 200)
	empty.call(t, "GET", chat, nil, 401)
	guestCounts(t, a, 0)
	g := empty.issue(t)
	if raw := g.call(t, "POST", "guest/session", nil, 200); !bytes.Contains(raw, []byte(g.id)) || bytes.Contains(raw, []byte("token")) {
		t.Fatal("did not reuse guest")
	}
	g.call(t, "GET", "state", nil, 401)
	g.call(t, "GET", "membership", nil, 401)
	g.call(t, "POST", "merge", nil, 401)
	g.call(t, "POST", "membership/checkout", nil, 401)
	initial := exploreTestResponse(t, a.request("GET", "tidepost", exploreInput{}), 200)
	question := exploreInput{ID: eventID(), Question: "谁在邮局？"}
	var opened exploreTestSnapshot
	if err := json.Unmarshal(g.call(t, "POST", chat, question, 200), &opened); err != nil || opened.SessionID == "" {
		t.Fatal(err)
	}
	link := chat + "?session=" + opened.SessionID
	g.call(t, "POST", link, question, 200)
	g.call(t, "GET", chat+"/sessions", nil, 200)
	g.call(t, "POST", chat+"/position", exploreInput{Chapter: "night-courier"}, 200)
	completeExploration(t, a, NewExplorationRuntime(a.db, 1, exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, turn.Publish("邮差。", nil, nil)
	})))
	g.call(t, "POST", role+"/confirm", map[string]bool{"watched": true}, 200)
	g.call(t, "GET", "weekly-follows", nil, 401)
	g.call(t, "POST", "weekly-follows", map[string]any{"work": work, "following": true}, 401)
	g.call(t, "GET", role+"/guess", nil, 401)
	g.call(t, "POST", role+"/guess", map[string]any{"revision": 1, "predictionIndex": 0}, 401)
	g.call(t, "GET", role+"/reveal", nil, 401)
	session := eventID()
	g.call(t, "POST", role+"/sessions", map[string]string{"id": session, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity}, 200)
	room := role + "/sessions/" + session
	speech := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: scene.Prompt}
	g.call(t, "POST", room, speech, 200)
	g.call(t, "POST", room, speech, 200)
	g.call(t, "POST", link, question, 200)
	// One question and one speech have been charged. Replays must not count twice.
	for i := 2; i < 10; i++ {
		g.call(t, "POST", room, roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "然后呢？"}, 200)
	}
	for _, raw := range [][]byte{
		g.call(t, "POST", room, roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: "给我看依据"}, 401),
		g.call(t, "POST", link, exploreInput{ID: eventID(), Question: "后来呢？"}, 401),
	} {
		if !bytes.Contains(raw, []byte("guest_trial_exhausted")) || !bytes.Contains(raw, []byte("10 轮")) {
			t.Fatal(string(raw))
		}
	}
	if calls.Load() != 9 {
		t.Fatal("model calls", calls.Load())
	}
	guestCounts(t, a, 1)
	before := g.call(t, "GET", room, nil, 200)
	code, hash, err := generateCode()
	if err != nil {
		t.Fatal(err)
	}
	const email = "runtime-fixture@example.invalid"
	a.exec(t, q.IssueCode, email, hash)
	var login struct{ Token string }
	if err := json.Unmarshal(g.call(t, "POST", "verify", map[string]string{"email": email, "code": code}, 200), &login); err != nil {
		t.Fatal(err)
	}
	a.token = login.Token
	guestCounts(t, a, 0)
	g.call(t, "GET", room, nil, 401)
	if res := a.readerRequest("GET", room, nil); res.Code != 200 || !bytes.Equal(before, res.Body.Bytes()) {
		t.Fatalf("lost roleplay: %s", res.Body)
	}
	claimed := exploreTestResponse(t, a.readerRequest("GET", link, nil), 200)
	if claimed.SessionID != opened.SessionID || len(claimed.Turns) != 1 || claimed.Turns[0].Answer != "邮差。" {
		t.Fatalf("lost exploration: %+v", claimed)
	}
	exploreTestResponse(t, a.request("GET", "tidepost?session="+initial.SessionID, exploreInput{}), 200)
	t.Setenv("FOLIO_GUEST_HOURLY_SESSIONS_PER_IP", "1")
	empty.call(t, "POST", "guest/session", nil, 429)
}

func TestGuestTrialLimits(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	empty := trialClient{api: a, ip: "192.0.2.1"}
	const chat = "exploration/tidepost"
	t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "0")
	empty.call(t, "POST", "guest/session", nil, 401)
	guestCounts(t, a, 0)
	t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "2")
	g := empty.issue(t)
	other := empty.issue(t)
	empty.issue(t)
	empty.call(t, "POST", "guest/session", nil, 429)
	t.Setenv("FOLIO_GUEST_DAILY_TURNS_PER_IP", "1")
	t.Setenv("FOLIO_GUEST_AI_DAILY_BUDGET", "1")
	in := exploreInput{ID: eventID(), Question: "渡口在哪里？"}
	g.call(t, "POST", chat, in, 200)
	a.exec(t, fixture.FailGuestTurn, in.ID)
	in.ID = eventID()
	g.call(t, "POST", chat, in, 200)
	g.call(t, "POST", chat+"/interrupt", exploreInput{ID: in.ID}, 200)
	in.ID = eventID()
	other.call(t, "POST", chat, in, 429)
	another := trialClient{api: a, ip: "192.0.2.2"}.issue(t)
	another.call(t, "POST", chat, in, 503)
	t.Setenv("FOLIO_GUEST_DAILY_TURNS_PER_IP", "6")
	t.Setenv("FOLIO_GUEST_AI_DAILY_BUDGET", "400")
	g.call(t, "POST", chat, in, 200)
	g.call(t, "POST", chat, exploreInput{ID: eventID(), Question: "还有谁？"}, 401)
	guestCounts(t, a, 4)
}

func TestPackTurnBeforeVisit(t *testing.T) {
	t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "3")
	a := newExplorationTestAPI(t, true)
	g := trialClient{api: a, pack: eventID() + "/" + eventID()}.issue(t)
	g.call(t, "POST", "exploration/tidepost", exploreInput{ID: eventID(), Question: "渡口在哪里？"}, 200)
	g.call(t, "POST", "pack/visit", nil, 204)
	completeExploration(t, a, NewExplorationRuntime(a.db, 1, exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, turn.Publish("邮差。", nil, nil)
	})))
	var row packRow
	if err := a.db.QueryRow(a.ctx, q.PackMetrics).Scan(&row.Pack, &row.Clicks, &row.First, &row.Second, &row.Claimed, &row.Third, &row.Logins); err != nil || row.Clicks != 1 || row.First != 1 {
		t.Fatal(row, err)
	}
}

func TestPackVisitAndClaim(t *testing.T) {
	t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "3")
	t.Setenv("PLAYER_METRICS_TOKEN", "local-metrics")
	a := newExplorationTestAPI(t, true)
	work, chapter, scene, _, _ := roleplayFixture(t)
	role := "roleplay/" + work + "/" + chapter
	g := trialClient{api: a}
	g.call(t, "POST", "pack/visit", nil, 400)
	pack := eventID()
	g.pack = pack + "/" + eventID()
	g.call(t, "POST", "pack/visit", nil, 204)
	g.call(t, "POST", "pack/visit", nil, 204)
	check := func(first, second, third, claimed int64) {
		t.Helper()
		raw := opsCall(t, a.router, "GET", "pack-metrics", "Bearer local-metrics", "", 200)
		var result struct{ Rows []packRow }
		if err := json.Unmarshal([]byte(raw), &result); err != nil || len(result.Rows) != 1 {
			t.Fatal(raw, err)
		}
		row := result.Rows[0]
		if row.Pack != pack || row.Clicks != 1 || row.First != first || row.Second != second || row.Third != third || row.Logins != claimed || row.Claimed != min(claimed, second) {
			t.Fatal(raw)
		}
	}
	check(0, 0, 0, 0)
	g = g.issue(t)
	g.call(t, "POST", "exploration/tidepost", exploreInput{ID: eventID(), Question: "渡口在哪里？"}, 200)
	check(0, 0, 0, 0)
	completeExploration(t, a, NewExplorationRuntime(a.db, 1, exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, turn.Publish("邮差。", nil, nil)
	})))
	check(1, 0, 0, 0)
	g.call(t, "POST", role+"/confirm", map[string]bool{"watched": true}, 200)
	id := eventID()
	g.call(t, "POST", role+"/sessions", map[string]string{"id": id, "scene": scene.ID, "readerIdentity": scene.ReaderIdentity}, 200)
	room := role + "/sessions/" + id
	input := roleplay.Input{ID: eventID(), Action: roleplay.Speak, Text: scene.Prompt}
	g.call(t, "POST", room, input, 200)
	g.call(t, "POST", room, input, 200)
	check(1, 1, 0, 0)
	if raw := g.call(t, "GET", "guest/allowance", nil, 200); !bytes.Contains(raw, []byte(`"remaining":1`)) || !bytes.Contains(raw, []byte(`"freeCredits":100`)) {
		t.Fatal(string(raw))
	}
	input.ID = eventID()
	g.call(t, "POST", room, input, 200)
	check(1, 1, 1, 0)
	code, hash, err := generateCode()
	if err != nil {
		t.Fatal(err)
	}
	const email = "runtime-fixture@example.invalid"
	a.exec(t, q.IssueCode, email, hash)
	g.call(t, "POST", "verify", map[string]string{"email": email, "code": code}, 200)
	check(1, 1, 1, 1)
	a.exec(t, fixture.AgePackEvents)
	check(1, 1, 1, 1)
	var count int
	if err := a.db.QueryRow(a.ctx, fixture.PackDetails).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}
