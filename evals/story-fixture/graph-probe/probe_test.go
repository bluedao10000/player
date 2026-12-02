package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/story"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type probeClaim struct{ Key, Domain, Subject, Predicate, Kind, Text, AssertionType string }
type probeRow struct {
	Work, Chapter, Before, After string
	Target, Edge                 probeClaim
}
type probeSource struct {
	Text, SHA256 string
	Citations    []struct{ URL, Locator string }
}
type probeChapter struct {
	Episode  *int
	Passages map[string]probeSource
}
type probeReceipt struct {
	Work         string             `json:"work"`
	Chapter      string             `json:"chapter"`
	EdgeKey      string             `json:"edgeKey"`
	TargetKey    string             `json:"targetKey"`
	TargetID     int64              `json:"targetRevision"`
	EdgeID       int64              `json:"edgeRevision,omitempty"`
	BeforeAnchor string             `json:"beforeAnchor"`
	AfterAnchor  string             `json:"afterAnchor"`
	Observations []probeObservation `json:"observations,omitempty"`
}
type probeObservation struct {
	Tool   string             `json:"tool"`
	Query  string             `json:"query"`
	Anchor string             `json:"anchor"`
	Cards  []exploration.Card `json:"cards"`
}

func TestGraphProbe(t *testing.T) {
	ctx := context.Background()
	root, stage := os.Getenv("GRAPH_PROBE_DIR"), os.Getenv("GRAPH_PROBE_STAGE")
	read := func(path string, out any) string {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf("%x", sha256.Sum256(b))
	}
	var specs []probeRow
	var corpus map[string]struct{ Chapters map[string]probeChapter }
	sha := read(filepath.Join(root, "candidates.json"), &specs)
	publishedSHA := read(filepath.Join(root, "../../story-v2/published.json"), &corpus)
	var approval struct{ Decision, Sha256, PublishedSha256, Reviewer, Reason string }
	if stage == "release" {
		read(filepath.Join(root, "approvals.json"), &approval)
		if approval.Decision != "approved" || approval.Sha256 != sha || approval.PublishedSha256 != publishedSHA || approval.Reviewer == "" || approval.Reason == "" {
			t.Fatal("missing independent decision for these exact files")
		}
	}
	dsn, err := url.Parse(os.Getenv("DATABASE_URL"))
	if err != nil || !slices.Contains([]string{"127.0.0.1", "localhost", "::1"}, dsn.Hostname()) || dsn.Path != "/story_replay" || dsn.Query().Get("search_path") != "story_benchmark" {
		t.Fatal("use local story_replay database and story_benchmark schema")
	}
	db, err := pgxpool.New(ctx, dsn.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var dbName, ns string
	if err := db.QueryRow(ctx, "SELECT current_database(),current_schema()").Scan(&dbName, &ns); err != nil || dbName != "story_replay" || ns != "story_benchmark" {
		t.Fatal("wrong database scope", err)
	}
	var baseline int
	if err := db.QueryRow(ctx, "SELECT count(DISTINCT(version_id,stable_key)) FROM story_assertions WHERE published_xid IS NOT NULL AND stable_key NOT LIKE 'probe-%'").Scan(&baseline); err != nil || baseline != 28 {
		t.Fatal("expected 28 published baseline assertions", baseline, err)
	}
	var results []probeReceipt
	for _, spec := range specs {
		sample := corpus[spec.Work].Chapters[spec.Chapter]
		byKey := map[string]story.Source{}
		err := pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
			rows, err := story.Sources(ctx, tx, spec.Work, spec.Chapter)
			if err != nil {
				return err
			}
			for _, s := range rows {
				key := strings.TrimPrefix(strings.TrimPrefix(s.Key, "evidence/"), "block/")
				byKey[key] = s
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		resolve := func(key string) story.Source {
			live, ok := byKey[key]
			p, known := sample.Passages[key]
			if !ok || !known || live.Text != p.Text || fmt.Sprintf("%x", sha256.Sum256([]byte(live.Text))) != p.SHA256 {
				t.Fatal("source changed", spec.Work, key)
			}
			var cites []string
			for _, c := range p.Citations {
				cites = append(cites, c.URL+" · "+c.Locator)
			}
			slices.Sort(cites)
			expected := strings.Join(cites, " / ")
			if sample.Episode == nil {
				expected += " · " + spec.Chapter + "/" + key
			}
			if len(cites) == 0 || live.Source != expected || live.Digest != story.Digest(live.Text, expected) {
				t.Fatal("source locator changed", key)
			}
			return live
		}
		before, after := resolve(spec.Before), resolve(spec.After)
		makeClaim := func(def probeClaim, refs ...story.Ref) story.Assertion {
			conf := 1.0
			if def.AssertionType == "interpretation" {
				conf = 0.8
			}
			return story.Assertion{Version: after.Version, Work: spec.Work, Key: def.Key, Domain: def.Domain, Subject: def.Subject,
				Predicate: def.Predicate, Text: def.Text, AssertionType: def.AssertionType, Confidence: conf, ReleaseOrder: sample.Episode,
				Evidence: refs, Reveal: after.Ref, Provenance: story.Provenance{Source: "editorial:folio/story-graph-probe/" + sha}}
		}
		getID := func(a story.Assertion) int64 {
			t.Helper()
			if stage == "observe" {
				var id int64
				err := db.QueryRow(ctx, "SELECT id FROM story_assertions WHERE version_id=$1 AND stable_key=$2 AND published_xid IS NOT NULL ORDER BY id DESC LIMIT 1", a.Version, a.Key).Scan(&id)
				if err != nil {
					t.Fatal(a.Key, err)
				}
				return id
			}
			id, err := story.Propose(ctx, db, a, "graph-probe-editor")
			if err != nil {
				t.Fatal(a.Key, err)
			}
			if stage == "release" {
				if err := story.Verify(ctx, db, id, approval.Reviewer, approval.Reason+" · "+sha); err != nil {
					t.Fatal(a.Key, err)
				}
				if err := story.Publish(ctx, db, id, "graph-probe-release"); err != nil {
					t.Fatal(a.Key, err)
				}
			}
			return id
		}
		target := makeClaim(spec.Target, after.Ref)
		id := getID(target)
		anchor := func(s story.Source) string {
			if _, fragment, ok := strings.Cut(s.Href, "#"); ok {
				return fragment
			}
			return "reading-" + strings.TrimPrefix(strings.TrimPrefix(s.Key, "evidence/"), "block/")
		}
		entry := probeReceipt{Work: spec.Work, Chapter: spec.Chapter, EdgeKey: spec.Edge.Key, TargetKey: target.Key, TargetID: id, BeforeAnchor: anchor(before), AfterAnchor: anchor(after)}
		if stage != "propose" {
			edge := makeClaim(spec.Edge, before.Ref, after.Ref)
			edge.Object = target.Key
			edge.Links = []story.Link{{Kind: spec.Edge.Kind, Key: target.Key, ID: id, Evidence: after.Ref}}
			entry.EdgeID = getID(edge)
			if stage == "observe" {
				tool := "get_event_causes"
				if edge.Domain == "narrative" {
					tool = "get_narrative_links"
				}
				lookup := func(name, key, at string) []exploration.Card {
					cards, err := exploration.LookupStoryAt(ctx, db, spec.Work, spec.Chapter, "", name, key, target.Version, at, exploration.StoryScope{})
					if err != nil {
						t.Fatal(name, err)
					}
					entry.Observations = append(entry.Observations, probeObservation{name, key, at, cards})
					return cards
				}
				early := lookup(tool, edge.Key, entry.BeforeAnchor)
				// Prove that the earlier anchor resolves to real evidence, not an empty invalid scope.
				visibleBefore := lookup("search_evidence", "", entry.BeforeAnchor)
				earlyTargets := lookup("get_story_events", target.Key, entry.BeforeAnchor)
				if len(early) != 0 || len(earlyTargets) != 0 || len(visibleBefore) == 0 {
					t.Fatal("invalid early scope", spec.Work)
				}
				for _, c := range visibleBefore {
					if strings.HasSuffix(c.ID, "/"+after.Key) {
						t.Fatal("future evidence at early anchor", c.ID)
					}
				}
				late := lookup(tool, edge.Key, entry.AfterAnchor)
				dest := lookup("get_story_events", target.Key, entry.AfterAnchor)
				if len(late) != 1 || len(dest) == 0 || len(late[0].Links) != 1 {
					t.Fatalf("missing edge/target %s: %d/%d", spec.Work, len(late), len(dest))
				}
				link := late[0].Links[0]
				wanted := fmt.Sprintf("%s/%d/assertion/%d", spec.Work, target.Version, id)
				index := slices.IndexFunc(dest, func(card exploration.Card) bool { return card.ID == wanted })
				if index < 0 {
					t.Fatal("expected exact endpoint revision", wanted)
				}
				endpoint := dest[index]
				beforeID := fmt.Sprintf("%s/%d/%s/%s", spec.Work, target.Version, spec.Chapter, before.Key)
				afterID := fmt.Sprintf("%s/%d/%s/%s", spec.Work, target.Version, spec.Chapter, after.Key)
				if link.Kind != spec.Edge.Kind || link.TargetID != endpoint.ID || link.EvidenceID != afterID ||
					late[0].Text != edge.Text || endpoint.Text != target.Text || late[0].AssertionType != edge.AssertionType ||
					!slices.Contains(late[0].EvidenceIDs, beforeID) || !slices.Contains(late[0].EvidenceIDs, afterID) || !slices.Contains(endpoint.EvidenceIDs, afterID) {
					t.Fatal("wrong directed relation or evidence", spec.Work, link)
				}
			}
		}
		results = append(results, entry)
	}
	b, err := json.MarshalIndent(map[string]any{"stage": stage, "candidateSHA256": sha, "publishedSHA256": publishedSHA, "baselineAssertions": baseline, "works": results}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("GRAPH_PROBE_OUTPUT"), append(b, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
}
