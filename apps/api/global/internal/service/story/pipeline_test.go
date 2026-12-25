package story_test

import (
	"context"
	"strings"
	"testing"

	"folio.local/apps/api/global/internal/repository/database"
	"folio.local/apps/api/global/internal/service/story"
	"folio.local/apps/api/global/internal/testsupport"
	"folio.local/apps/api/global/internal/testsupport/fixtures"
	"folio.local/apps/api/global/internal/testsupport/knowledge"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestAssertionPublication(t *testing.T) {
	ctx := context.Background()
	db := testsupport.Database(t)
	// Opening an initialized database again must retain the same migration ledger.
	again, err := database.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
	var count int
	if err = db.QueryRow(ctx, fixtures.StoryMigrationCount).Scan(&count); err != nil || count != 1 {
		t.Fatalf("migration applied %d times, %v", count, err)
	}
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	sources := func(chapter string) []story.Source {
		var result []story.Source
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			var err error
			result, err = story.Sources(ctx, tx, "tidepost", chapter)
			return err
		})
		if err != nil || len(result) == 0 {
			t.Fatalf("sources: %v %v", result, err)
		}
		return result
	}
	first, later := sources("night-courier"), sources("last-ferry")
	a := story.Assertion{Work: "tidepost", Version: first[0].Version, Key: "mio-letter", Domain: "character", Subject: "mio", Predicate: "choice", Text: "阿澪带走了信。", AssertionType: "fact", Confidence: 1,
		Evidence: []story.Ref{first[len(first)-1].Ref}, Reveal: first[len(first)-1].Ref, Awareness: map[string]story.Ref{"captain": later[0].Ref}, Provenance: story.Provenance{Source: "editorial"}}
	lookup := func(snapshot string) []story.Assertion {
		t.Helper()
		var result []story.Assertion
		if err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			var err error
			result, err = story.Published(ctx, tx, a.Version, []string{"character"}, snapshot)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return result
	}
	before := snapshot(t, db)
	t.Run("concurrent extraction retries share a single revision", func(t *testing.T) {
		claim := a
		claim.Key = "concurrent-extraction"
		type receipt struct {
			id  int64
			err error
		}
		start := make(chan struct{})
		receipts := make(chan receipt, 4)
		for range cap(receipts) {
			go func() {
				<-start
				id, err := story.Propose(ctx, db, claim, "extractor")
				receipts <- receipt{id, err}
			}()
		}
		close(start)
		var first int64
		for range cap(receipts) {
			got := <-receipts
			if got.err != nil || got.id < 1 || (first != 0 && first != got.id) {
				t.Errorf("concurrent proposal returned %d, %v; first receipt %d", got.id, got.err, first)
			}
			if first == 0 {
				first = got.id
			}
		}
	})
	a.AwarenessStoryFrom = map[string]int{"captain": 8}
	id, err := story.Propose(ctx, db, a, "extractor")
	if err != nil {
		t.Fatal(err)
	}
	replay, err := story.Propose(ctx, db, a, "extractor")
	if err != nil || replay != id {
		t.Fatalf("idempotent: %d %d %v", id, replay, err)
	}
	competing := a
	competing.Text = "另一个解释。"
	if _, err := story.Propose(ctx, db, competing, "extractor"); err == nil {
		t.Fatal("competing claim accepted")
	}
	if err := story.Verify(ctx, db, id, "extractor", "review"); err == nil {
		t.Fatal("self reviewed")
	}
	if err := story.Publish(ctx, db, id, "operator"); err == nil {
		t.Fatal("published without review")
	}
	if err := story.Verify(ctx, db, id, "reviewer", "核对原文及认知边界"); err != nil {
		t.Fatal(err)
	}
	if len(lookup("")) != 0 {
		t.Fatal("verified candidate visible")
	}
	if err := story.Publish(ctx, db, id, "operator"); err != nil {
		t.Fatal(err)
	}
	if err := story.Publish(ctx, db, id, "operator"); err != nil {
		t.Fatal(err)
	}
	after := snapshot(t, db)
	items := lookup(after)
	if len(items) != 1 || items[0].Evidence[0] != a.Evidence[0] || items[0].Awareness["captain"] != later[0].Ref || items[0].Reveal != a.Reveal || items[0].AwarenessStoryFrom["captain"] != 8 {
		t.Fatalf("invalid roundtrip %+v", items)
	}
	if len(lookup(before)) != 0 || len(lookup("1:1:")) != 0 {
		t.Fatal("pre-publication turn gained evidence")
	}
	if _, err := story.Propose(ctx, db, competing, "extractor"); err == nil {
		t.Fatal("supersedes must be explicit")
	}
	competing.Supersedes = id
	next, err := story.Propose(ctx, db, competing, "extractor")
	if err != nil {
		t.Fatal(err)
	}
	if err := story.Verify(ctx, db, next, "reviewer", "复核修订"); err != nil {
		t.Fatal(err)
	}
	if err := story.Publish(ctx, db, next, "operator"); err != nil {
		t.Fatal(err)
	}
	if head := lookup(""); len(head) != 1 || head[0].ID != next {
		t.Fatal(head)
	}
	if old := lookup(after); len(old) != 1 || old[0].ID != id {
		t.Fatalf("historical turn drifted %+v", old)
	}
	if err := story.Reject(ctx, db, next, "reviewer", "撤回"); err == nil {
		t.Fatal("mutated published revision")
	}

	for _, kind := range []string{"hypothesis", "reader_theory", "generated_content"} {
		draft := a
		draft.Key = kind
		draft.AssertionType = kind
		candidate, err := story.Propose(ctx, db, draft, "extractor")
		if err != nil {
			t.Fatal(err)
		}
		if err := story.Verify(ctx, db, candidate, "reviewer", "reason"); err == nil {
			t.Fatal(kind)
		}
		if err := story.Publish(ctx, db, candidate, "operator"); err == nil {
			t.Fatal(kind)
		}
		if err := story.Reject(ctx, db, candidate, "reviewer", "无事实依据"); err != nil {
			t.Fatal(err)
		}
		if _, err := story.Propose(ctx, db, draft, "extractor"); err == nil {
			t.Fatal("replayed rejected content")
		}
	}
	for _, mutate := range []func(*story.Assertion){
		func(x *story.Assertion) { x.AwarenessStoryFrom = map[string]int{"keeper": 1} },
		func(x *story.Assertion) { x.Domain = "style"; x.Subject = x.Work },
		func(x *story.Assertion) { x.Domain = "style"; x.Subject = "unnamed-world" },
		func(x *story.Assertion) { x.Text = strings.Repeat("字", 1201) },
		func(x *story.Assertion) { x.Evidence = make([]story.Ref, 9) },
		func(x *story.Assertion) { x.Version++ },
		func(x *story.Assertion) { x.Subject = "absent" },
		func(x *story.Assertion) { x.Work = "naruto-tv-2002" },
		func(x *story.Assertion) { x.Reveal.Digest = strings.Repeat("0", 64) },
		func(x *story.Assertion) { x.Awareness = map[string]story.Ref{"absent": a.Reveal} },
		func(x *story.Assertion) {
			r := a.Reveal
			r.Chapter = "last-ferry"
			x.Awareness = map[string]story.Ref{"mio": r}
		},
		func(x *story.Assertion) { x.Domain = "relationship"; x.Object = "mio" },
	} {
		bad := a
		bad.Key = "invalid"
		mutate(&bad)
		if _, err := story.Propose(ctx, db, bad, "extractor"); err == nil {
			t.Fatalf("invalid candidate accepted: %+v", bad)
		}
	}
	style := a
	style.Key = "two-chapter-pacing"
	style.Domain = "style"
	style.Subject = style.Work
	style.Predicate = "pacing"
	style.AssertionType = "interpretation"
	style.Evidence = append([]story.Ref{first[0].Ref}, later[0].Ref)
	if _, err := story.Propose(ctx, db, style, "extractor"); err != nil {
		t.Fatal(err)
	}
	t.Run("published event endpoints and citation integrity", func(t *testing.T) {
		publish := func(x story.Assertion) int64 {
			t.Helper()
			id, err := story.Propose(ctx, db, x, "writer")
			if err != nil {
				t.Fatal(err)
			}
			if err = story.Verify(ctx, db, id, "reviewer", "对照两端和主张引用"); err != nil {
				t.Fatal(err)
			}
			if err = story.Publish(ctx, db, id, "operator"); err != nil {
				t.Fatal(err)
			}
			return id
		}
		target := a
		target.Key = "event-receipt"
		target.Domain = "event"
		target.Predicate = "action"
		target.AwarenessStoryFrom = nil
		targetID := publish(target)
		link := story.Link{Kind: "trigger", Key: target.Key, ID: targetID, Evidence: a.Evidence[0]}
		edge := a
		edge.Key = "event-trigger"
		edge.Links = []story.Link{link}
		for _, bad := range []story.Link{
			{Kind: "cause", Key: target.Key, ID: targetID, Evidence: first[0].Ref},
			{Kind: "cause", Key: "other", ID: targetID, Evidence: link.Evidence},
			{Kind: "cause", Key: target.Key, ID: targetID + 100000, Evidence: link.Evidence},
			{Kind: "cause", Key: a.Key, ID: next, Evidence: link.Evidence},
		} {
			x := edge
			x.Links = []story.Link{bad}
			if _, err := story.Propose(ctx, db, x, "writer"); err == nil {
				t.Fatalf("invalid endpoint %+v accepted", bad)
			}
		}
		edgeID := publish(edge)
		old := snapshot(t, db)
		target.Supersedes = targetID
		target.Text += " 修订。"
		publish(target)
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			current, err := story.PublishedByID(ctx, tx, edge.Version, edgeID, "")
			if err != nil {
				return err
			}
			if len(current.Links) != 1 || current.Links[0] != link {
				t.Fatalf("link roundtrip %+v", current.Links)
			}
			if _, err = story.PublishedByID(ctx, tx, edge.Version, targetID, ""); err != pgx.ErrNoRows {
				t.Fatalf("superseded endpoint: %v", err)
			}
			if _, err = story.PublishedByID(ctx, tx, edge.Version+1, targetID, old); err != pgx.ErrNoRows {
				t.Fatalf("wrong edition: %v", err)
			}
			past, err := story.PublishedByID(ctx, tx, edge.Version, targetID, old)
			if err != nil {
				return err
			}
			if _, known := past.AwarenessStoryFrom["captain"]; known {
				t.Fatal("unknown acquisition time inferred")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		edge.Key = "stale-edge"
		if _, err := story.Propose(ctx, db, edge, "writer"); err == nil {
			t.Fatal("superseded target accepted")
		}
	})
	b := a
	b.Key = "changed-source"
	newID, err := story.Propose(ctx, db, b, "extractor")
	if err != nil {
		t.Fatal(err)
	}
	if err := story.Verify(ctx, db, newID, "reviewer", "证据核对一致"); err != nil {
		t.Fatal(err)
	}
	// Only the independently stored awareness passage changes after verification.
	if _, err := db.Exec(ctx, fixtures.ModifyStoryBlock, a.Version, later[0].Chapter, strings.TrimPrefix(later[0].Key, "evidence/block/")); err != nil {
		t.Fatal(err)
	}
	if err := story.Publish(ctx, db, newID, "operator"); err == nil {
		t.Fatal("source changed after verification, publication must fail")
	}
}

func snapshot(t *testing.T, db *pgxpool.Pool) string {
	t.Helper()
	var s string
	if err := db.QueryRow(context.Background(), fixtures.StorySnapshot).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}
