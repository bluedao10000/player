package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"folio.local/apps/api/global/internal/agentclient"
	"folio.local/apps/api/global/internal/config"
	billingquery "folio.local/apps/api/global/internal/repository/queries/billing"
	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/exploration"
	domain "folio.local/apps/api/global/internal/service/storysession"
	"folio.local/apps/api/global/internal/testsupport"
	"folio.local/apps/api/global/internal/testsupport/fixtures"
	"folio.local/apps/api/global/internal/testsupport/knowledge"
)

func TestReaderStoryBranchLifecycle(t *testing.T) {
	const token = "test-scene-credentials-32-characters"
	const scoped = "fixture-reader-scene-key-xxxxxxxxxxxxxxxx"
	t.Setenv("FOLIO_EXPLORATION_TOKEN", token)
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	ctx := context.Background()
	db := testsupport.Database(t)
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	type identity struct{ id, token string }
	account := func(email string) (who identity) {
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			if e := tx.QueryRow(ctx, q.FindOrCreateReader, email).Scan(&who.id); e != nil {
				return e
			}
			var e error
			who.token, e = newSession(ctx, tx, who.id)
			return e
		})
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	owner := account("branch-owner@example.invalid")
	stranger := account("branch-other@example.invalid")
	router := gin.New()
	Routes(router, db)
	call := func(who identity, method, path string, body any, want int, out any) {
		t.Helper()
		b, _ := json.Marshal(body)
		r := httptest.NewRequest(method, "/api/v1/reader/exploration/tidepost"+path, bytes.NewReader(b))
		r.Header.Set("Authorization", "Bearer "+who.token)
		r.Header.Set("X-Reader-ID", who.id)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if strings.Contains(w.Body.String(), token) || strings.Contains(w.Body.String(), scoped) {
			t.Fatal("scene credential leaked in reader response")
		}
		if w.Code != want {
			t.Fatalf("%s %s -> %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		if out != nil {
			if e := json.Unmarshal(w.Body.Bytes(), out); e != nil {
				t.Fatal(e)
			}
		}
	}
	var session struct{ SessionID string }
	call(owner, "GET", "", nil, 200, &session)
	suffix := "?session=" + session.SessionID
	parent := eventID()
	create := map[string]any{"id": parent}
	var root domain.View
	call(owner, "POST", "/branches"+suffix, create, 200, &root)
	if root.Branch.Revision != 0 || root.Branch.Version < 1 {
		t.Fatal(root)
	}
	call(owner, "POST", "/branches"+suffix, create, 200, &root)
	path := "/branches/" + parent
	call(stranger, "GET", path+suffix, nil, 404, nil)
	var other struct{ SessionID string }
	call(owner, "POST", "/sessions", map[string]string{"id": eventID()}, 200, &other)
	call(owner, "GET", path+"?session="+other.SessionID, nil, 404, nil)
	src := eventID()
	version := root.Branch.Version
	card := exploration.Card{ID: fmt.Sprintf("tidepost/%d/night-courier/evidence/one", version), Kind: "evidence", Title: "船票", Text: "她捏紧了票。", Source: "第一章", Href: "/story/a"}
	if _, err := db.Exec(ctx, fixtures.InsertStoryBranchSource, owner.id, session.SessionID, src, version, []exploration.Card{card}); err != nil {
		t.Fatal(err)
	}
	var dispatched, busy, denied, interrupted atomic.Int64
	var busyTurn, interruptedTurn atomic.Value
	const forkQuestion = "从检查点续写"
	forkForUnderstanding := eventID()
	snapshotID := strings.Repeat("a", 64)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/story/scene" || r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("X-Folio-Agent-Token") != scoped {
			w.WriteHeader(403)
			return
		}
		var in domain.SceneInput
		if e := json.NewDecoder(r.Body).Decode(&in); e != nil {
			w.WriteHeader(400)
			return
		}
		if len(in.Cards) != 1 || in.Work != "tidepost" || in.SessionID != session.SessionID || in.Cards[0].ID != card.ID {
			w.WriteHeader(400)
			return
		}
		dispatched.Add(1)
		switch in.Question {
		case "传输中断":
			if interrupted.Add(1) == 1 {
				interruptedTurn.Store(in.TurnID)
				w.Header().Set("Content-Length", "1024")
				fmt.Fprint(w, `{"scene":`)
				return
			}
			if interruptedTurn.Load() != in.TurnID {
				t.Error("reattachment changed the durable turn ID")
			}
		case "服务忙":
			if busy.Add(1) == 1 {
				busyTurn.Store(in.TurnID)
			} else if busyTurn.Load() != in.TurnID {
				t.Error("retries changed the durable turn ID")
			}
			if busy.Load() <= 5 {
				w.Header().Set("Retry-After", "120")
				w.WriteHeader(429)
				return
			}
		case "认证失败", "权限错误":
			denied.Add(1)
			status := 401
			if in.Question == "权限错误" {
				status = 403
			}
			w.WriteHeader(status)
			fmt.Fprint(w, token, scoped)
			return
		case "执行超时":
			w.WriteHeader(504)
			fmt.Fprint(w, token, scoped)
			return
		}
		prose := "凛收起车票。"
		f := domain.Finalization{Events: []domain.Event{{Text: prose}}, StateChanges: []domain.Change{{Subject: "凛", Key: "ticket", Before: "", After: "held"}}, RelationshipChanges: []domain.RelationshipChange{},
			Memories:  []domain.MemoryChange{{ID: "ticket", Scope: "character", Subject: "凛", Text: "车票", Quote: prose, Action: "memorize", Related: []string{}}},
			Questions: []string{}, Evidence: []string{card.ID}}
		if in.Question == "事实审核失败" {
			w.WriteHeader(422)
			json.NewEncoder(w).Encode(domain.NewDiagnostic("review", []string{"fact[0].canon 引用了未揭晓的人物", token + " " + scoped}))
			return
		}
		if in.Question == "删除审核" {
			f.Evidence = []string{"unseen"}
		}
		projection := &domain.Understanding{SchemaVersion: 1, WorkVersion: fmt.Sprintf("tidepost/%d", version), BranchID: in.BranchID,
			BranchRevision: in.Revision, Revision: 1, SnapshotID: snapshotID, Findings: []json.RawMessage{}, Changes: []json.RawMessage{}}
		if in.Question == forkQuestion {
			if in.PreviousUnderstanding == nil || in.PreviousUnderstanding.SnapshotID != snapshotID ||
				in.State.Understanding != nil || in.UnderstandingAncestorID != parent {
				http.Error(w, "missing authoritative parent understanding", 400)
				return
			}
			projection.Revision = 2
			projection.SnapshotID = strings.Repeat("b", 64)
			projection.ParentSnapshotID = &snapshotID
			f.Memories = []domain.MemoryChange{}
			f.StateChanges = []domain.Change{}
		}
		json.NewEncoder(w).Encode(domain.Scene{Understanding: projection, Scene: prose, FactReviewed: true, NarrativeReviewed: true, Finalization: f})
	}))
	defer agent.Close()
	t.Setenv("FOLIO_AGENT_READER_LANE", "reader-cn")
	t.Setenv("FOLIO_AGENT_READER_CN_URL", agent.URL)
	t.Setenv("FOLIO_AGENT_READER_CN_TOKEN_READER_SCENE", scoped)
	agents, err := config.LoadAPIAgents()
	if err != nil {
		t.Fatal(err)
	}
	router = gin.New()
	RoutesWithAgents(router, db, agents)
	generate := sceneGenerator(agents.Scene(), time.Now)
	zero := int64(0)
	in := domain.Request{ID: eventID(), ExpectedRevision: &zero, Question: "继续", SourceTurnID: src}
	t.Setenv("FOLIO_STORY_RUNTIME_VARIANT", "")
	call(owner, "POST", path+"/turns"+suffix, in, 403, nil)
	t.Setenv("FOLIO_STORY_RUNTIME_VARIANT", "foundation-v1")
	call(owner, "POST", path+"/turns"+suffix, in, 202, nil)
	call(owner, "POST", path+"/turns"+suffix, in, 202, nil)
	different := in
	different.Question = "冲突"
	call(owner, "POST", path+"/turns"+suffix, different, 409, nil)
	different.ID = eventID()
	call(owner, "POST", path+"/turns"+suffix, different, 409, nil)
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { _, e := domain.RunOne(ctx, db, generate); errs <- e }()
	}
	for i := 0; i < 2; i++ {
		if e := <-errs; e != nil {
			t.Fatal(e)
		}
	}
	var made domain.Result
	t.Setenv("FOLIO_STORY_RUNTIME_VARIANT", "")
	call(owner, "POST", path+"/turns"+suffix, in, 200, &made)
	t.Setenv("FOLIO_STORY_RUNTIME_VARIANT", "foundation-v1")
	if made.State.Understanding != nil || dispatched.Load() != 1 || made.Branch.Revision != 1 || made.State.Memories["ticket"].Quote != "凛收起车票。" {
		t.Fatal(made)
	}
	var membership struct {
		UsedMicro   int
		CreditUsage []struct{ Reason string }
	}
	var summary []byte
	if err := db.QueryRow(ctx, billingquery.PlanSummary, owner.id, false).Scan(&summary); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(summary, &membership); err != nil || membership.UsedMicro != 1000000 ||
		len(membership.CreditUsage) != 1 || membership.CreditUsage[0].Reason != "story_scene" {
		t.Fatalf("unexpected scene credit charge: %s (%v)", summary, err)
	}
	var history struct{ Turns []domain.Turn }
	child := eventID()
	call(owner, "POST", "/branches"+suffix, map[string]any{"id": child, "parentId": parent, "parentRevision": 1}, 200, nil)
	call(owner, "GET", "/branches/"+child+"/turns"+suffix, nil, 200, &history)
	if len(history.Turns) != 1 || history.Turns[0].BranchID != parent {
		t.Fatal(history)
	}
	// Fork input and output keep lineage in the committed PG snapshots. Reader JSON omits it.
	call(owner, "POST", "/branches"+suffix, map[string]any{"id": forkForUnderstanding, "parentId": parent, "parentRevision": 1}, 200, nil)
	forkIn := domain.Request{ID: eventID(), ExpectedRevision: &zero, Question: forkQuestion, SourceTurnID: src}
	forkPath := "/branches/" + forkForUnderstanding + "/turns" + suffix
	call(owner, "POST", forkPath, forkIn, 202, nil)
	if _, err := domain.RunOne(ctx, db, generate); err != nil {
		t.Fatal(err)
	}
	var publicFork domain.Result
	call(owner, "POST", forkPath, forkIn, 200, &publicFork)
	storedFork, err := domain.Get(ctx, db, domain.Scope{Reader: owner.id, Work: "tidepost", Session: session.SessionID}, forkForUnderstanding)
	if err != nil || publicFork.State.Understanding != nil || storedFork.State.Understanding == nil ||
		storedFork.State.Understanding.Revision != 2 || storedFork.State.Understanding.ParentSnapshotID == nil ||
		*storedFork.State.Understanding.ParentSnapshotID != snapshotID {
		t.Fatal("missing private fork lineage", err)
	}
	var recalled struct{ Memories []domain.Memory }
	call(owner, "GET", "/branches/"+child+"/memories"+suffix+"&scope=character&q=车票", nil, 200, &recalled)
	if len(recalled.Memories) != 1 || recalled.Memories[0].Turn != in.ID {
		t.Fatal(recalled)
	}
	back := eventID()
	var rollback domain.View
	call(owner, "POST", path+"/rollback"+suffix, map[string]any{"id": back, "revision": 0}, 200, &rollback)
	if rollback.State.LastScene != "" || rollback.Branch.ParentID == nil {
		t.Fatal(rollback)
	}
	var comparison domain.Comparison
	call(owner, "GET", path+"/compare"+suffix+"&other="+back, nil, 200, &comparison)
	if len(comparison.Differences) == 0 {
		t.Fatal("missing differences")
	}
	one := int64(1)
	bad := domain.Request{ID: eventID(), Question: "删除审核", SourceTurnID: src, ExpectedRevision: &one}
	call(owner, "POST", path+"/turns"+suffix, bad, 202, nil)
	if _, e := domain.RunOne(ctx, db, generate); e != nil {
		t.Fatal(e)
	}
	call(owner, "POST", path+"/turns"+suffix, bad, 422, nil)
	call(owner, "GET", path+suffix, nil, 200, &root)
	if root.Branch.Revision != 1 {
		t.Fatal(root)
	}
	rejected := bad
	rejected.ID = eventID()
	rejected.Question = "事实审核失败"
	call(owner, "POST", path+"/turns"+suffix, rejected, 202, nil)
	if _, e := domain.RunOne(ctx, db, generate); e != nil {
		t.Fatal(e)
	}
	var failed struct{ Diagnostic domain.Diagnostic }
	call(owner, "POST", path+"/turns"+suffix, rejected, 422, &failed)
	if failed.Diagnostic.Stage != "review" || len(failed.Diagnostic.Issues) != 2 || failed.Diagnostic.Issues[0] != "fact[0].canon 引用了未揭晓的人物" || failed.Diagnostic.Issues[1] != "[redacted] [redacted]" {
		t.Fatal(failed)
	}
	var workMemory struct{ Cards []exploration.Card }
	call(owner, "GET", path+"/memories"+suffix+"&scope=work&sourceTurnId="+src, nil, 200, &workMemory)
	if len(workMemory.Cards) != 1 || workMemory.Cards[0].ID != card.ID {
		t.Fatal(workMemory)
	}
	var raw struct {
		Exploration []domain.RawTurn
		Turns       []domain.Turn
	}
	call(owner, "GET", path+"/memories"+suffix+"&scope=raw", nil, 200, &raw)
	if len(raw.Exploration) != 1 || raw.Exploration[0].ID != src || len(raw.Turns) != 1 {
		t.Fatal(raw)
	}
	memoryPath := "/branches/" + child + "/memories"
	revision := int64(0)
	mem := domain.MemoryRequest{ID: eventID(), SourceTurnID: src, ExpectedRevision: &revision, OriginalText: "我想让场景保持轻松", Memory: domain.MemoryChange{ID: "style", Scope: "user", Subject: "user", Text: "保持轻松", Quote: "我想让场景保持轻松", Action: "memorize", Related: []string{}}}
	var updated domain.Result
	call(owner, "POST", memoryPath+suffix, mem, 200, &updated)
	if updated.Branch.Revision != 1 || updated.State.LastScene != made.State.LastScene || updated.State.Memories["style"].Text != "保持轻松" {
		t.Fatal(updated)
	}
	call(owner, "POST", memoryPath+suffix, mem, 200, &updated)
	conflicting := mem
	conflicting.OriginalText = "换个说法"
	call(owner, "POST", memoryPath+suffix, conflicting, 409, nil)
	revision = 1
	mem.ID = eventID()
	mem.OriginalText = "现在保持严肃"
	mem.Memory.Text = "保持严肃"
	mem.Memory.Quote = mem.OriginalText
	mem.Memory.Action = "revise"
	call(owner, "POST", memoryPath+suffix, mem, 200, &updated)
	revision = 2
	mem.ID = eventID()
	mem.Memory.Action = "forget"
	updated = domain.Result{}
	call(owner, "POST", memoryPath+suffix, mem, 200, &updated)
	if _, ok := updated.State.Memories["style"]; ok {
		t.Fatal(updated)
	}
	call(owner, "GET", memoryPath+"/style/history"+suffix, nil, 200, &history)
	if len(history.Turns) != 3 || history.Turns[0].MemoryRequest.OriginalText != "我想让场景保持轻松" {
		t.Fatal(history)
	}
	revision = 3
	mem.ID = eventID()
	mem.OriginalText = ""
	mem.AnchorBranchID = parent
	mem.AnchorSceneID = in.ID
	mem.Memory = domain.MemoryChange{ID: "journey", Scope: "session", Subject: "session", Text: "车票", Quote: "凛收起车票。", Action: "memorize", Related: []string{}}
	call(owner, "POST", memoryPath+suffix, mem, 200, &updated)
	revision = 0
	mem.ID = eventID()
	call(owner, "POST", "/branches/"+back+"/memories"+suffix, mem, 404, nil)
	call(owner, "GET", path+"/memories"+suffix+"&scope=user", nil, 200, &recalled)
	if len(recalled.Memories) > 0 {
		t.Fatal("private edit escaped fork")
	}
	call(stranger, "GET", memoryPath+"/style/history"+suffix, nil, 404, nil)

	if _, err := db.Exec(ctx, fixtures.ExhaustFreeQuota, owner.id); err != nil {
		t.Fatal(err)
	}
	call(owner, "POST", path+"/turns"+suffix, in, 200, nil)
	blocked := in
	blocked.ID = eventID()
	blocked.ExpectedRevision = &one
	call(owner, "POST", path+"/turns"+suffix, blocked, 429, nil)
	call(owner, "POST", suffix, exploreInput{ID: eventID(), Question: "再问一题"}, 429, nil)

	// Exercise the durable scheduler independently of the daily admission-limit fixture.
	t.Setenv("FOLIO_READER_AI_QUOTA", "")
	readJob := func(id, wantStatus string, wantAttempts, wantFailures, wantDelay int, wantStage string) {
		t.Helper()
		var attempts, failures int
		var status, stage string
		var delay *float64
		err := db.QueryRow(ctx, fixtures.SceneJobLease, id).Scan(&status, &attempts, &failures, &delay, &stage)
		if err != nil || status != wantStatus || attempts != wantAttempts || failures != wantFailures || stage != wantStage ||
			(wantDelay == 0 && delay != nil) || (wantDelay != 0 && (delay == nil || *delay > float64(wantDelay) || *delay <= float64(wantDelay-3))) {
			t.Fatalf("job %s: %s attempts=%d failures=%d delay=%v stage=%q err=%v", id, status, attempts, failures, delay, stage, err)
		}
	}
	advanceLease := func(id string) {
		t.Helper()
		if _, err := db.Exec(ctx, fixtures.ExpireSceneJobLease, id); err != nil {
			t.Fatal(err)
		}
	}
	enqueue := func(question string) (string, domain.Request) {
		t.Helper()
		branch := eventID()
		call(owner, "POST", "/branches"+suffix, map[string]any{"id": branch}, 200, nil)
		url := "/branches/" + branch + "/turns" + suffix
		request := domain.Request{ID: eventID(), Question: question, SourceTurnID: src, ExpectedRevision: &zero}
		call(owner, "POST", url, request, 202, nil)
		return url, request
	}
	run := func(want bool) error {
		t.Helper()
		did, err := domain.RunOne(ctx, db, generate)
		if did != want {
			t.Fatalf("claimed=%v want=%v error=%v", did, want, err)
		}
		return err
	}

	interruptedURL, interruptedJob := enqueue("传输中断")
	if err := run(true); err != nil {
		t.Fatal(err)
	}
	readJob(interruptedJob.ID, "queued", 1, 1, 2, "")
	call(owner, "POST", interruptedURL, interruptedJob, 202, nil)
	advanceLease(interruptedJob.ID)
	if err := run(true); err != nil {
		t.Fatal(err)
	}
	readJob(interruptedJob.ID, "done", 2, 1, 0, "")
	call(owner, "POST", interruptedURL, interruptedJob, 200, nil)
	if interrupted.Load() != 2 {
		t.Fatal("expected one reattachment")
	}

	busyURL, busyJob := enqueue("服务忙")
	for attempt := 1; attempt <= 5; attempt++ {
		if err := run(true); err != nil {
			t.Fatal(err)
		}
		readJob(busyJob.ID, "queued", attempt, 0, 120, "")
		call(owner, "POST", busyURL, busyJob, 202, nil)
		if err := run(false); err != nil {
			t.Fatal(err)
		}
		if attempt == 1 {
			for i, question := range []string{"认证失败", "权限错误"} {
				authURL, job := enqueue(question)
				var auth *domain.AuthError
				err := run(true)
				if !errors.As(err, &auth) || auth.Status != []int{401, 403}[i] || auth.Lane != agentclient.ReaderCN ||
					strings.Contains(err.Error(), token) || strings.Contains(err.Error(), scoped) {
					t.Fatalf("auth result: %v", err)
				}
				readJob(job.ID, "failed", 1, 0, 0, "agent_auth")
				var diagnostic string
				if err := db.QueryRow(ctx, fixtures.SceneJobDiagnostic, job.ID).Scan(&diagnostic); err != nil ||
					strings.Contains(diagnostic, token) || strings.Contains(diagnostic, scoped) {
					t.Fatal("unsafe persisted scene auth diagnostic")
				}
				call(owner, "POST", authURL, job, 503, nil)
			}
		}
		advanceLease(busyJob.ID)
	}
	if err := run(true); err != nil {
		t.Fatal(err)
	}
	readJob(busyJob.ID, "done", 6, 0, 0, "")
	call(owner, "POST", busyURL, busyJob, 200, nil)
	call(owner, "POST", busyURL, busyJob, 200, nil)
	if busy.Load() != 6 || denied.Load() != 2 {
		t.Fatal("unexpected number of model calls")
	}

	deadlineURL, deadlineJob := enqueue("执行超时")
	for attempt, delay := range []int{15, 30, 60} {
		if err := run(true); err != nil {
			t.Fatal(err)
		}
		readJob(deadlineJob.ID, "queued", attempt+1, attempt+1, delay, "")
		if err := run(false); err != nil {
			t.Fatal(err)
		}
		advanceLease(deadlineJob.ID)
	}
	if err := run(true); err != nil {
		t.Fatal(err)
	}
	readJob(deadlineJob.ID, "failed", 4, 4, 0, "generation")
	call(owner, "POST", deadlineURL, deadlineJob, 422, nil)

	staleURL, staleJob := enqueue("被接管")
	started := make(chan struct{})
	release := make(chan struct{})
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	staleFinished := make(chan error, 1)
	go func() {
		_, err := domain.RunOne(ctx, db, func(ctx context.Context, input domain.SceneInput) (domain.Scene, error) {
			close(started)
			<-release
			return generate(ctx, input)
		})
		staleFinished <- err
	}()
	select {
	case <-started:
	case err := <-staleFinished:
		t.Fatalf("stale worker failed to attach: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("stale worker did not start")
	}
	advanceLease(staleJob.ID)
	if did, err := domain.RunOne(ctx, db, func(context.Context, domain.SceneInput) (domain.Scene, error) {
		return domain.Scene{}, &domain.BusyError{Delay: 120}
	}); !did || err != nil {
		t.Fatalf("second lease failed: %v", err)
	}
	close(release)
	if err := <-staleFinished; err != nil {
		t.Fatal(err)
	}
	readJob(staleJob.ID, "queued", 2, 0, 120, "")
	call(owner, "POST", staleURL, staleJob, 202, nil)
	advanceLease(staleJob.ID)
	if err := run(true); err != nil {
		t.Fatal(err)
	}
	call(owner, "POST", staleURL, staleJob, 200, nil)
	readJob(staleJob.ID, "done", 3, 0, 0, "")
	if err := db.QueryRow(ctx, billingquery.PlanSummary, owner.id, false).Scan(&summary); err != nil {
		t.Fatal(err)
	}
	// The original scene, public fork, and three recovered jobs each cost one credit.
	if err := json.Unmarshal(summary, &membership); err != nil || membership.UsedMicro != 5_000_000 {
		t.Fatalf("scene retries changed the debit total: %d (%v)", membership.UsedMicro, err)
	}

}

func TestAgentSceneHTTPPolicy(t *testing.T) {
	const token = "fixture-scene-bearer-xxxxxxxxxxxxxxxxxx"
	const scoped = "fixture-scene-scope-yyyyyyyyyyyyyyyyyyy"
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	id := "12345678-1234-4123-8765-123456789abc"
	input := domain.SceneInput{TurnID: id, SessionID: id, BranchID: id, Work: "sample-work", Version: 1,
		Question: "接下来会怎样？", Cards: []exploration.Card{}}
	for _, tc := range []struct {
		name, retry, body string
		status, delay     int
		want              error
		legacy            bool
	}{
		{"ok", "", `{"scene":"新一幕","factReviewed":true,"narrativeReviewed":true,"finalization":{}}`, 200, 0, nil, false},
		{"pending", "", "", 202, 0, domain.ErrPending, true},
		{"strict pending", "", "", 202, 0, domain.ErrUnavailable, false},
		{"invalid", "", token, 400, 0, domain.ErrInvalid, false},
		{"conflict", "", token, 409, 0, domain.ErrInvalid, false},
		{"too large", "", token, 413, 0, domain.ErrInvalid, false},
		{"diagnostic", "", fmt.Sprintf(`{"stage":"review","issues":[%q,%q]}`, token, scoped), 422, 0, domain.ErrInvalid, false},
		{"diagnostic over limit", "", `{"stage":"review"}` + strings.Repeat(" ", 64<<10), 422, 0, domain.ErrInvalid, false},
		{"interrupted response", "", `{"scene":"` + token + scoped, 200, 0, agentclient.ErrReadReply, false},
		{"incomplete JSON", "", `{"scene":`, 200, 0, domain.ErrInvalid, false},
		{"trailing response", "", `{"finalization":{}}{}`, 200, 0, domain.ErrInvalid, false},
		{"seconds", "22", "", 429, 22, nil, false},
		{"date", now.Add(25 * time.Second).Format(http.TimeFormat), "", 429, 25, nil, false},
		{"expired", now.Add(-time.Hour).Format(http.TimeFormat), "", 429, 2, nil, false},
		{"missing", "", "", 429, 2, nil, false},
		{"invalid", "+23", "", 429, 2, nil, false},
		{"minimum", "0", "", 429, 2, nil, false},
		{"overflow", "999999999999999999999999", "", 429, 300, nil, false},
		{"unauthorized", "", token + scoped, 401, 0, nil, false},
		{"forbidden", "", token + scoped, 403, 0, nil, false},
		{"deadline", "", token, 504, 0, domain.ErrDeadline, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+token || (!tc.legacy && r.Header.Get("X-Folio-Agent-Token") != scoped) {
					t.Error("missing scene authentication")
				}
				if tc.retry != "" {
					w.Header().Set("Retry-After", tc.retry)
				}
				if tc.name == "interrupted response" {
					var attached domain.SceneInput
					if err := json.NewDecoder(r.Body).Decode(&attached); err != nil || attached.TurnID != input.TurnID {
						t.Errorf("unexpected durable attachment: %v", err)
					}
					if attempts.Add(1) == 2 {
						fmt.Fprint(w, `{"scene":"已完成","factReviewed":true,"narrativeReviewed":true,"finalization":{}}`)
						return
					}
					w.Header().Set("Content-Length", "1024")
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			lane, keys := agentclient.ReaderCN, map[agentclient.Scope]string{agentclient.ReaderSceneScope: scoped}
			if tc.legacy {
				lane, keys = agentclient.Legacy, nil
			}
			target, err := agentclient.NewTarget(lane, server.URL, token, keys)
			if err != nil {
				t.Fatal(err)
			}
			scene, err := generateScene(t.Context(), target, func() time.Time { return now }, input)
			switch tc.status {
			case 429:
				var busy *domain.BusyError
				if !errors.As(err, &busy) || busy.Delay != tc.delay {
					t.Fatalf("busy result: %v", err)
				}
			case 401, 403:
				var auth *domain.AuthError
				if !errors.As(err, &auth) || auth.Lane != lane || auth.Status != tc.status {
					t.Fatalf("auth result: %v", err)
				}
			default:
				if !errors.Is(err, tc.want) {
					t.Fatalf("got %v, want %v", err, tc.want)
				}
			}
			if err != nil && (strings.Contains(err.Error(), token) || strings.Contains(err.Error(), scoped)) {
				t.Fatal("agent response leaked credentials")
			}
			if tc.name == "ok" && (scene.Scene != "新一幕" || !scene.FactReviewed || !scene.NarrativeReviewed) {
				t.Fatalf("bad scene: %+v", scene)
			}
			if tc.name == "interrupted response" {
				scene, err = generateScene(t.Context(), target, func() time.Time { return now }, input)
				if err != nil || scene.Scene != "已完成" || !scene.FactReviewed || !scene.NarrativeReviewed {
					t.Fatalf("reattachment did not complete: %+v %v", scene, err)
				}
			}
			if tc.name == "diagnostic" {
				var diagnostic *domain.Diagnostic
				if !errors.As(err, &diagnostic) || strings.Join(diagnostic.Issues, " ") != "[redacted] [redacted]" {
					t.Fatalf("unredacted or missing private diagnostic: %v", err)
				}
			}
		})
	}

	target, err := agentclient.NewTarget(agentclient.ReaderCN, "https://unused.invalid", token,
		map[agentclient.Scope]string{agentclient.ReaderSceneScope: scoped})
	if err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*domain.SceneInput){
		func(v *domain.SceneInput) { v.TurnID = strings.ToUpper(id) },
		func(v *domain.SceneInput) { v.Work = "Not a slug" },
		func(v *domain.SceneInput) { v.Cards = make([]exploration.Card, 17) },
		func(v *domain.SceneInput) { v.CastNames = make([]string, 129) },
		func(v *domain.SceneInput) { v.Question = strings.Repeat("问", 1501) },
		func(v *domain.SceneInput) { v.Cards = []exploration.Card{{Text: strings.Repeat("a", 1<<20)}} },
	} {
		bad := input
		mutate(&bad)
		if _, err := generateScene(t.Context(), target, time.Now, bad); !errors.Is(err, domain.ErrInvalid) {
			t.Fatalf("bad scene reached agent: %v", err)
		}
	}
}
