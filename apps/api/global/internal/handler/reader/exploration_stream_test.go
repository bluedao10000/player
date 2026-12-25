package reader

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	domain "folio.local/apps/api/global/internal/service/exploration"
	fixture "folio.local/apps/api/global/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestExplorationStreamCursorAndBoundedPreview(t *testing.T) {
	for _, test := range []struct {
		query, header string
		want          int64
		invalid       bool
	}{
		{want: 0},
		{query: "?after=10", want: 10},
		{query: "?after=-1", header: "12", want: 12},
		{query: "?after=", invalid: true},
		{query: "?after=%ZZ", invalid: true},
		{query: "?after=-1", invalid: true},
		{query: "?after=9223372036854775808", invalid: true},
		{header: "+1", invalid: true},
	} {
		req := httptest.NewRequest("GET", "/"+test.query, nil)
		if test.header != "" {
			req.Header.Set("Last-Event-ID", test.header)
		}
		got, err := explorationCursor(req)
		if (err != nil) != test.invalid || (err == nil && got != test.want) {
			t.Errorf("%+v: got %d, %v", test, got, err)
		}
	}
	broker := &explorationBroker{done: make(chan struct{})}
	sub, unsubscribe := broker.subscribe("run")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	turn := TurnExecution{stream: broker, ctx: ctx, key: executionKey{"run", 1}}
	for range cap(sub.deltas) + 1 {
		turn.EmitPreview("文", 0)
		broker.wake("run")
	}
	if len(sub.deltas) != cap(sub.deltas) || len(sub.wakeup) != 1 {
		t.Fatal("subscriber did not bound and coalesce its queues")
	}
	<-sub.deltas
	turn.key.attempt = 2
	turn.EmitPreview("新", 0)
	broker.discardStalePreviews(sub, 2)
	if len(sub.deltas) != 1 || (<-sub.deltas).Attempt != 2 {
		t.Fatal("discarding stale previews did not preserve the new attempt")
	}
	unsubscribe()
	if len(broker.runs) != 0 {
		t.Fatal("subscriber leaked")
	}
	broker.close()
	broker.close()
	<-broker.done
}

type testExploreStream struct {
	*http.Response
	reader *bufio.Reader
}

func openTestExploreStream(t *testing.T, url, token, reader, cursor string, status int) testExploreStream {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Reader-ID", reader)
	if cursor != "" {
		req.Header.Set("Last-Event-ID", cursor)
	}
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { response.Body.Close() })
	if response.StatusCode != status {
		data, _ := io.ReadAll(response.Body)
		t.Fatalf("HTTP %d, want %d: %s", response.StatusCode, status, data)
	}
	return testExploreStream{response, bufio.NewReader(response.Body)}
}

func (s testExploreStream) event(t *testing.T, kind, id string) map[string]any {
	t.Helper()
	for {
		var frame []string
		for {
			line, err := s.reader.ReadString('\n')
			if err != nil {
				t.Fatalf("scan %s: %v", kind, err)
			}
			if line == "\n" {
				break
			}
			if !strings.HasPrefix(line, ":") {
				frame = append(frame, strings.TrimSuffix(line, "\n"))
			}
		}
		if len(frame) == 0 {
			continue
		}
		want := []string{"event: " + kind}
		if id != "" {
			want = append([]string{"id: " + id}, want...)
		}
		if len(frame) != len(want)+1 || !slices.Equal(frame[:len(frame)-1], want) {
			t.Fatalf("frame %q, want %q and data", frame, want)
		}
		var data map[string]any
		if err := json.Unmarshal([]byte(strings.TrimPrefix(frame[len(frame)-1], "data: ")), &data); err != nil {
			t.Fatal(err)
		}
		if id != "" && data["seq"] != id {
			t.Fatalf("payload sequence %v, want %s", data["seq"], id)
		}
		return data
	}
}

func (s testExploreStream) eof(t *testing.T) {
	t.Helper()
	if data, err := io.ReadAll(s.reader); err != nil || len(data) != 0 {
		t.Fatalf("expected clean EOF, got %q and %v", data, err)
	}
}

func TestExplorationStreamReplayAndStop(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	t.Setenv("FOLIO_EXPLORATION_STREAM_ENABLED", "")
	const work = "tidepost"
	session := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200).SessionID
	query := "?session=" + session

	owner := NewExplorationRuntime(a.db, 1, nil)
	ownerRouter := gin.New()
	Routes(ownerRouter, a.db, owner)
	a.router = ownerRouter
	local := httptest.NewServer(ownerRouter)
	t.Cleanup(local.Close)

	// Start only the listener on the replica. Its event stream cannot see
	// previews from the owner or accidentally claim a turn for the test.
	const replicaName = "exploration-stream-replica"
	replicaConfig := a.db.Config()
	replicaConfig.ConnConfig.RuntimeParams["application_name"] = replicaName
	replicaDB, err := pgxpool.NewWithConfig(a.ctx, replicaConfig)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(replicaDB.Close)
	replica := NewExplorationRuntime(replicaDB, 1, nil)
	ctx, cancel := context.WithCancel(a.ctx)
	listenerDone := make(chan struct{})
	go func() {
		defer close(listenerDone)
		replica.listen(ctx)
	}()
	t.Cleanup(func() { cancel(); <-listenerDone })
	replicaRouter := gin.New()
	Routes(replicaRouter, a.db, replica)
	remote := httptest.NewServer(replicaRouter)
	t.Cleanup(remote.Close)

	id := eventID()
	exploreTestResponse(t, a.request("POST", work+query, exploreInput{ID: id, Question: "何が届いた？", Locale: json.RawMessage(`"ja"`)}), 200)
	job := explTestClaim(t, a, owner)
	run := explTestExecution(t, a, owner, job)
	run.stream = &owner.stream
	turnPath := work + "/turns/" + id
	snapshotPath := "/api/v1/reader/exploration/" + turnPath
	eventPath := snapshotPath + "/events"
	get := func(base, after, header string, status int) testExploreStream {
		return openTestExploreStream(t, base+eventPath+query+after, a.token, a.reader, header, status)
	}

	// Both handlers have flushed headers before any event is written.
	live := get(local.URL, "", "", 200)
	if live.Header.Get("Content-Type") != "text/event-stream; charset=utf-8" ||
		live.Header.Get("X-Accel-Buffering") != "no" || live.Header.Get("X-Content-Type-Options") != "nosniff" ||
		live.Header.Get("Cache-Control") != "private, no-store, no-transform" {
		t.Fatalf("unexpected stream headers: %v", live.Header)
	}
	cross := get(remote.URL, "", "", 200)
	notice, unsubscribe := replica.stream.subscribe(job.Run)
	defer unsubscribe()
	// pg_stat_activity exposes the completed LISTEN command for the dedicated
	// listener. Wait for registration before testing delivery through NOTIFY.
	wait, stopWait := context.WithTimeout(a.ctx, 3*time.Second)
	defer stopWait()
	for {
		var count int
		if err := a.db.QueryRow(wait, fixture.ExploreRuntimeListeners, replicaName,
			q.ListenExplorationStop).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count > 0 {
			break
		}
		select {
		case <-wait.Done():
			t.Fatal("replica listener was not registered")
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err := run.Stage("gather"); err != nil {
		t.Fatal(err)
	}
	explTestWait(t, notice.wakeup)
	if stage := live.event(t, "stage", "1"); stage["response_locale"] != nil {
		t.Fatalf("unexpected locale on stage: %v", stage)
	}
	cross.event(t, "stage", "1")
	receipt, err := run.BeginTool("get_context", "第一幕")
	if err != nil {
		t.Fatal(err)
	}
	card := domain.Card{ID: "source-one", Kind: "scene", Text: "邮局的灯亮了。"}
	if err := run.EndTool(receipt.ID, []domain.Card{card}, "", "", nil); err != nil {
		t.Fatal(err)
	}
	live.event(t, "tool", "2")
	if tool := live.event(t, "tool", "3"); tool["status"] != "completed" || tool["count"] != float64(1) {
		t.Fatalf("unexpected tool result: %v", tool)
	}
	run.EmitPreview(card.Text, 0)
	if preview := live.event(t, "delta", ""); preview["delta"] != card.Text || preview["attempt"] != float64(1) ||
		preview["fromByte"] != float64(0) || preview["response_locale"] != "ja" {
		t.Fatalf("unexpected preview: %v", preview)
	}
	presentation := &CompanionPresentation{
		Media: []ExplorationMedia{{
			ID: "still-one", Kind: "still", AfterParagraph: 1, CardIDs: []string{card.ID},
			Image: "/art/post-office.webp", Href: "/work/tidepost", Caption: card.Text,
		}},
		Bindings: []AnswerBinding{{Paragraph: 1, CardIDs: []string{card.ID}}},
	}
	if err := run.Publish(card.Text, []domain.Card{card}, presentation); err != nil {
		t.Fatal(err)
	}
	if checkpoint := live.event(t, "checkpoint", "4"); checkpoint["answer"] != card.Text || checkpoint["response_locale"] != "ja" {
		t.Fatalf("unexpected checkpoint: %v", checkpoint)
	}
	if media := live.event(t, "media", "5"); media["response_locale"] != nil {
		t.Fatalf("unexpected locale on media: %v", media)
	}
	if err := run.finish(a.ctx, TurnResult{Outcome: "local_answer", AnswerStatus: "full"}); err != nil {
		t.Fatal(err)
	}
	if done := live.event(t, "done", "6"); done["answer"] != card.Text || done["status"] != "completed" || done["response_locale"] != "ja" {
		t.Fatalf("unexpected terminal event: %v", done)
	}
	live.eof(t)
	cross.event(t, "tool", "2")
	cross.event(t, "tool", "3")
	if checkpoint := cross.event(t, "checkpoint", "4"); checkpoint["response_locale"] != "ja" {
		t.Fatalf("missing locale on replica: %v", checkpoint)
	}
	cross.event(t, "media", "5")
	cross.event(t, "done", "6")
	cross.eof(t)

	replay := get(remote.URL, "&after=0", "4", 200)
	replay.event(t, "media", "5")
	if done := replay.event(t, "done", "6"); done["response_locale"] != "ja" {
		t.Fatalf("missing locale on replay: %v", done)
	}
	replay.eof(t)
	replay = get(remote.URL, "&after=5", "", 200)
	replay.event(t, "done", "6")
	replay.eof(t)
	replay = get(remote.URL, "&after=6", "", 200)
	if frame := replay.event(t, "done", ""); frame["turn"].(map[string]any)["response_locale"] != "ja" {
		t.Fatalf("unexpected terminal snapshot: %v", frame)
	}
	replay.eof(t)
	var kinds []string
	if err := a.db.QueryRow(a.ctx, fixture.ExploreStreamKinds, job.Run).Scan(&kinds); err != nil ||
		!slices.Equal(kinds, []string{"stage", "tool", "tool", "checkpoint", "media", "done"}) {
		t.Fatalf("unexpected PG events: %v, %v", kinds, err)
	}
	a.exec(t, fixture.ExploreStreamDeleteEvents, job.Run)
	replay = get(remote.URL, "&after=1", "", 200)
	if frame := replay.event(t, "done", "6"); frame["turn"].(map[string]any)["response_locale"] != "ja" {
		t.Fatalf("missing authoritative fallback: %+v", frame)
	}
	replay.eof(t)

	stopped := a.submit(t, session)
	stoppedRun := explTestExecution(t, a, owner, explTestClaim(t, a, owner))
	stoppedStream := openTestExploreStream(t, remote.URL+"/api/v1/reader/exploration/"+work+"/turns/"+stopped+"/events"+query,
		a.token, a.reader, "", 200)
	stoppedState := exploreTestResponse(t, a.request("POST", work+"/interrupt"+query, exploreInput{ID: stopped}), 200)
	if stoppedState.Turns[0].ResponseLocale != "ja" || stoppedState.Turns[1].ResponseLocale != "zh-CN" {
		t.Fatalf("unexpected interrupt state: %+v", stoppedState)
	}
	if event := stoppedStream.event(t, "interrupted", "1"); event["response_locale"] != "zh-CN" {
		t.Fatalf("unexpected interrupt event: %v", event)
	}
	stoppedStream.eof(t)
	if err := stoppedRun.Publish("late", nil, nil); !errors.Is(err, ErrExplorationLeaseLost) {
		t.Fatalf("late checkpoint after Stop: %v", err)
	}

	lost := a.submit(t, session)
	lostRun := explTestExecution(t, a, owner, explTestClaim(t, a, owner))
	if err := lostRun.Publish(card.Text, nil, nil); err != nil {
		t.Fatal(err)
	}
	a.exec(t, fixture.ExpireExploreRuntimeLease, lostRun.Job.Run)
	a.exec(t, q.GoRecoverLost)
	lostStream := openTestExploreStream(t, remote.URL+"/api/v1/reader/exploration/"+work+"/turns/"+lost+"/events"+query,
		a.token, a.reader, "1", 200)
	if event := lostStream.event(t, "failed", "2"); event["errorCode"] != "worker_lost" || event["answer"] != card.Text || event["response_locale"] != "zh-CN" {
		t.Fatalf("lost worker did not preserve the checkpoint: %v", event)
	}
	lostStream.eof(t)

	read := func(id, locale string, wantVersion bool) {
		t.Helper()
		response := a.request("GET", work+"/turns/"+id+query, exploreInput{})
		var data struct{ Turn exploreTurn }
		if response.Code != 200 || response.Header().Get("Cache-Control") != "private, no-store" ||
			json.Unmarshal(response.Body.Bytes(), &data) != nil || data.Turn.ID != id || data.Turn.ResponseLocale != locale ||
			(wantVersion && (data.Turn.StreamVersion == nil || *data.Turn.StreamVersion != 1)) ||
			(!wantVersion && data.Turn.StreamVersion != nil) {
			t.Fatalf("unexpected turn snapshot %d: %s", response.Code, response.Body)
		}
	}
	read(id, "ja", true)
	for _, disabled := range []string{"0", " FaLsE \t"} {
		t.Setenv("FOLIO_EXPLORATION_STREAM_ENABLED", disabled)
		get(local.URL, "", "", 409)
		read(id, "ja", true)
	}
	t.Setenv("FOLIO_EXPLORATION_STREAM_ENABLED", "")
	historical := eventID()
	a.exec(t, fixture.InsertLegacyExploreTurn, a.reader, session, historical, job.Version, "旧问题", job.Chapter,
		job.Scene, "旧回答。", "")
	for _, legacyID := range []string{historical} {
		read(legacyID, "zh-CN", false)
		legacyStream := openTestExploreStream(t, local.URL+"/api/v1/reader/exploration/"+work+"/turns/"+legacyID+"/events"+query,
			a.token, a.reader, "", 409)
		if data, _ := io.ReadAll(legacyStream.reader); !strings.Contains(string(data), "stream_unavailable") {
			t.Fatalf("unexpected legacy response: %s", data)
		}
	}

	var other, otherToken string
	fixtureErr := pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(a.ctx, q.FindOrCreateReader, "another-reader@example.invalid").Scan(&other); err != nil {
			return err
		}
		var err error
		otherToken, err = newSession(a.ctx, tx, other)
		return err
	})
	if fixtureErr != nil {
		t.Fatal(fixtureErr)
	}
	otherSession := exploreTestResponse(t, a.request("POST", work+"/sessions", exploreInput{ID: eventID()}), 200).SessionID
	for _, path := range []string{snapshotPath, eventPath} {
		openTestExploreStream(t, local.URL+path+query, otherToken, other, "", 404)
		openTestExploreStream(t, local.URL+path+"?session="+otherSession, a.token, a.reader, "", 404)
		openTestExploreStream(t, local.URL+path+"?session=not-a-uuid", a.token, a.reader, "", 400)
		openTestExploreStream(t, local.URL+path+query, "", "", "", 401)
	}
	get(local.URL, "&after=-1", "", 400)
	get(local.URL, "", "-1", 400)
}

func TestExplorationStreamSnapshotUsesCurrentProcess(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		modelFrames(w, localExcerpt, true)
	}))
	t.Cleanup(gateway.Close)
	runtime := NewExplorationRuntime(a.db, 1, configuredExploration(t, a, gateway))
	const work = "tidepost"
	session := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200).SessionID
	query := "?session=" + session
	id := eventID()
	exploreTestResponse(t, a.request("POST", work+query, exploreInput{
		ID: id, Question: "信封上写着什么？", Chapter: "night-courier",
	}), 200)
	assertProcess := func(status string, attempt int) {
		t.Helper()
		response := a.request("GET", work+"/turns/"+id+query, exploreInput{})
		var data struct{ Turn exploreTurn }
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &data) != nil ||
			data.Turn.Status != status || data.Turn.StreamAttempt == nil || *data.Turn.StreamAttempt != attempt {
			t.Fatalf("unexpected turn snapshot %d: %s", response.Code, response.Body)
		}
		var steps []struct{ Kind, Name string }
		if err := json.Unmarshal(data.Turn.Process, &steps); err != nil {
			t.Fatal(err)
		}
		count := 0
		for _, step := range steps {
			if step.Kind == "stage" && step.Name == "understand" {
				count++
			}
		}
		if count != 1 {
			t.Fatalf("expected one understand stage at attempt %d, got %+v", attempt, steps)
		}
	}
	assertProcess("running", 0)
	completeExploration(t, a, runtime)
	assertProcess("completed", 1)
}

func TestExplorationStreamTakeoverDiscardsStalePreviews(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	t.Setenv("FOLIO_EXPLORATION_STREAM_ENABLED", "1")
	const work = "tidepost"
	session := exploreTestResponse(t, a.request("GET", work, exploreInput{}), 200).SessionID
	id := eventID()
	exploreTestResponse(t, a.request("POST", work+"?session="+session, exploreInput{
		ID: id, Question: "무엇이 도착했어?", Locale: json.RawMessage(`"ko"`),
	}), 200)
	first := NewExplorationRuntime(a.db, 1, nil)
	old := explTestExecution(t, a, first, explTestClaim(t, a, first))

	started := make(chan *TurnExecution, 1)
	next := NewExplorationRuntime(a.db, 1, exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		started <- turn
		<-ctx.Done()
		return TurnResult{}, ctx.Err()
	}))
	// Route the stale worker's previews through the SSE server's broker.
	old.stream = &next.stream
	router := gin.New()
	Routes(router, a.db, next)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	url := server.URL + "/api/v1/reader/exploration/" + work + "/turns/" + id + "/events?session=" + session
	live := openTestExploreStream(t, url, a.token, a.reader, "1", 200)
	assertAttempt := func(snapshot map[string]any, attempt int) {
		t.Helper()
		turn, ok := snapshot["turn"].(map[string]any)
		if !ok || turn["streamAttempt"] != float64(attempt) || turn["response_locale"] != "ko" {
			t.Fatalf("snapshot did not identify attempt %d: %v", attempt, snapshot)
		}
	}
	assertAttempt(live.event(t, "snapshot", "0"), 1)
	old.EmitPreview("旧预览", 0)
	if preview := live.event(t, "delta", ""); preview["attempt"] != float64(1) {
		t.Fatalf("unexpected first attempt preview: %v", preview)
	}

	// Listen directly so the database notification and the wakeup from claim()
	// are verified independently of each other and of the SSE poll timer.
	listener, err := pgx.ConnectConfig(a.ctx, a.db.Config().ConnConfig)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close(a.ctx) })
	if _, err := listener.Exec(a.ctx, q.ListenExplorationEvents); err != nil {
		t.Fatal(err)
	}
	local, unsubscribe := next.stream.subscribe(old.Job.Run)
	defer unsubscribe()
	a.exec(t, fixture.ExpireExploreRuntimeLease, old.Job.Run)
	ctx, cancel := context.WithCancel(a.ctx)
	t.Cleanup(func() { cancel(); next.workers.Wait() })
	next.claim(ctx)
	current := explTestWait(t, started)
	if current.Job.Run != old.Job.Run || current.Job.Attempt != 2 || current.Job.ResponseLocale != "ko" {
		t.Fatalf("unexpected takeover job: %+v", current.Job)
	}
	explTestWait(t, local.wakeup)
	old.EmitPreview("迟到的预览", 0)
	current.EmitPreview("新预览", 0)
	if preview := live.event(t, "delta", ""); preview["attempt"] != float64(2) || preview["delta"] != "新预览" || preview["response_locale"] != "ko" {
		t.Fatalf("unexpected takeover preview: %v", preview)
	}
	wait, stop := context.WithTimeout(a.ctx, time.Second)
	defer stop()
	if notice, err := listener.WaitForNotification(wait); err != nil || notice.Payload != old.Job.Run {
		t.Fatalf("missing claim notification: %v, %v", notice, err)
	}

	fallback := openTestExploreStream(t, url, a.token, a.reader, "1", 200)
	assertAttempt(fallback.event(t, "snapshot", "0"), 2)
	old.EmitPreview("迟到的预览", 0)
	current.EmitPreview("新连接上的预览", 0)
	if preview := fallback.event(t, "delta", ""); preview["attempt"] != float64(2) || preview["delta"] != "新连接上的预览" {
		t.Fatalf("unexpected preview after snapshot fallback: %v", preview)
	}
}
