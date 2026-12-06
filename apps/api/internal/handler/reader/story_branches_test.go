package reader

import (
	billingquery "anime-agent/api/internal/repository/queries/billing"
	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	domain "anime-agent/api/internal/service/storysession"
	"anime-agent/api/internal/testsupport"
	"anime-agent/api/internal/testsupport/fixtures"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestReaderStoryBranchLifecycle(t *testing.T) {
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
	if _, e := db.Exec(ctx, q.Exploration["Submit"], owner.id, "tidepost", session.SessionID, src, "来源", "night-courier", "", root.Branch.Version, "", nil, nil, nil, nil, nil, nil, nil, nil); e != nil {
		t.Fatal(e)
	}
	var run, question, chapter, scene, anchor, title, edition string
	var version int64
	var attempt int
	var allowSpoilers bool
	if e := db.QueryRow(ctx, q.Exploration["Claim"], owner.id, "tidepost", session.SessionID).Scan(&run, &question, &chapter, &scene, &version, &anchor, &attempt, &title, &edition, &allowSpoilers); e != nil {
		t.Fatal(e)
	}
	card := exploration.Card{ID: fmt.Sprintf("tidepost/%d/night-courier/evidence/one", version), Kind: "evidence", Title: "船票", Text: "她捏紧了票。", Source: "第一章", Href: "/story/a"}
	cards, _ := json.Marshal([]exploration.Card{card})
	if _, e := db.Exec(ctx, q.Exploration["Finish"], run, attempt, "completed", "读到了车票。", cards, nil, "full"); e != nil {
		t.Fatal(e)
	}
	const token = "test-scene-credentials-32-characters"
	t.Setenv("FOLIO_EXPLORATION_TOKEN", token)
	var dispatched atomic.Int64
	const forkQuestion = "从检查点续写"
	forkForUnderstanding := eventID()
	snapshotID := strings.Repeat("a", 64)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/story/scene" || r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(403)
			return
		}
		var in domain.SceneInput
		if e := json.NewDecoder(r.Body).Decode(&in); e != nil {
			w.WriteHeader(400)
			return
		}
		if len(in.Cards) != 1 || in.Work != "tidepost" || in.SessionID != session.SessionID || in.Cards[0].ID != card.ID || (in.BranchID != parent && in.BranchID != forkForUnderstanding) {
			w.WriteHeader(400)
			return
		}
		dispatched.Add(1)
		prose := "凛收起车票。"
		f := domain.Finalization{Events: []domain.Event{{Text: prose}}, StateChanges: []domain.Change{{Subject: "凛", Key: "ticket", Before: "", After: "held"}}, RelationshipChanges: []domain.RelationshipChange{},
			Memories:  []domain.MemoryChange{{ID: "ticket", Scope: "character", Subject: "凛", Text: "车票", Quote: prose, Action: "memorize", Related: []string{}}},
			Questions: []string{}, Evidence: []string{card.ID}}
		if in.Question == "事实审核失败" {
			w.WriteHeader(422)
			json.NewEncoder(w).Encode(domain.NewDiagnostic("review", []string{"fact[0].canon 引用了未揭晓的人物"}))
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
	t.Setenv("KNOWLEDGE_RESEARCH_URL", agent.URL)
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
		go func() { _, e := domain.RunOne(ctx, db, generateScene); errs <- e }()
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
	if _, err := domain.RunOne(ctx, db, generateScene); err != nil {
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
	if _, e := domain.RunOne(ctx, db, generateScene); e != nil {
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
	if _, e := domain.RunOne(ctx, db, generateScene); e != nil {
		t.Fatal(e)
	}
	var failed struct{ Diagnostic domain.Diagnostic }
	call(owner, "POST", path+"/turns"+suffix, rejected, 422, &failed)
	if failed.Diagnostic.Stage != "review" || len(failed.Diagnostic.Issues) != 1 || failed.Diagnostic.Issues[0] != "fact[0].canon 引用了未揭晓的人物" {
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

}
