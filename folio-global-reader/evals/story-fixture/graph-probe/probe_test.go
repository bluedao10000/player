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
	Tool     string             `json:"tool"`
	Query    string             `json:"query"`
	Anchor   string             `json:"anchor"`
	Cards    []exploration.Card `json:"cards"`
	Question string             `json:"question,omitempty"`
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
		if stage == "observe-context" && spec.Work != "naruto-tv-2002" {
			continue
		}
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
			if stage == "observe" || stage == "observe-context" {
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
			if stage == "observe-context" {
				var recorded struct {
					Work, Chapter, Scene, Anchor, Question string
					Calls                                  []struct {
						Tool, Query, Perspective string
						StoryAt                  *int
					}
				}
				read(filepath.Join(root, "after/naruto-lunch.json"), &recorded)
				if recorded.Work != spec.Work || recorded.Chapter != spec.Chapter || len(recorded.Calls) != 2 {
					t.Fatal("original Naruto callback scope drifted")
				}
				for _, call := range recorded.Calls {
					for _, at := range []string{recorded.Anchor, entry.BeforeAnchor} {
						cards, err := exploration.LookupStoryAt(ctx, db, recorded.Work, recorded.Chapter, recorded.Scene, call.Tool, call.Query, target.Version, at,
							exploration.StoryScope{Question: recorded.Question, Perspective: call.Perspective, StoryAt: call.StoryAt})
						if err != nil || len(cards) == 0 || len(cards) > 12 {
							t.Fatal("invalid context replay", len(cards), err)
						}
						entry.Observations = append(entry.Observations, probeObservation{Tool: call.Tool, Query: call.Query, Anchor: at, Cards: cards})
						edgeCardID := fmt.Sprintf("%s/%d/assertion/%d", spec.Work, target.Version, entry.EdgeID)
						targetCardID := fmt.Sprintf("%s/%d/assertion/%d", spec.Work, target.Version, entry.TargetID)
						beforeID := fmt.Sprintf("%s/%d/%s/%s", spec.Work, target.Version, spec.Chapter, before.Key)
						afterID := fmt.Sprintf("%s/%d/%s/%s", spec.Work, target.Version, spec.Chapter, after.Key)
						position := slices.IndexFunc(cards, func(card exploration.Card) bool { return card.ID == edgeCardID })
						if at == recorded.Anchor {
							if position < 0 || len(cards[position].Links) != 1 ||
								cards[position].Links[0] != (exploration.CardLink{Kind: edge.Links[0].Kind, TargetID: targetCardID, EvidenceID: afterID}) ||
								!slices.Contains(cards[position].EvidenceIDs, beforeID) || !slices.Contains(cards[position].EvidenceIDs, afterID) {
								t.Fatal("historical callback failed to retrieve the reviewed relation", call.Query, position)
							}
						} else if position >= 0 || slices.ContainsFunc(cards, func(card exploration.Card) bool { return card.ID == afterID }) {
							t.Fatal("context disclosed the last beat early", call.Query)
						}
						t.Logf("get_context query=%q anchor=%q cards=%d edge_rank=%d", call.Query, at, len(cards), position+1)
					}
				}
				for _, tc := range []struct {
					question, anchor string
					wantLunch        bool
				}{
					{"从木桩和便当开始，把这段第七班的故事讲给新读者。", entry.BeforeAnchor, true},
					{"把第一集开场讲给一个新读者听。", entry.BeforeAnchor, false},
				} {
					cards, err := exploration.LookupStoryAt(ctx, db, spec.Work, spec.Chapter, "", "get_context", "", target.Version, tc.anchor,
						exploration.StoryScope{Question: tc.question})
					lunch := slices.ContainsFunc(cards, func(card exploration.Card) bool { return strings.HasSuffix(card.ID, "/"+before.Key) })
					ending := slices.ContainsFunc(cards, func(card exploration.Card) bool { return strings.HasSuffix(card.ID, "/"+after.Key) })
					if err != nil || len(cards) == 0 || lunch != tc.wantLunch || ending {
						t.Fatal("wrong opening or scene scope", tc.question, cards, err)
					}
					entry.Observations = append(entry.Observations, probeObservation{Tool: "get_context", Anchor: tc.anchor, Cards: cards, Question: tc.question})
					t.Logf("get_context question=%q anchor=%q cards=%d lunch=%t ending=%t", tc.question, tc.anchor, len(cards), lunch, ending)
				}
			}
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
					entry.Observations = append(entry.Observations, probeObservation{Tool: name, Query: key, Anchor: at, Cards: cards})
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
	report := map[string]any{"stage": stage, "candidateSHA256": sha, "publishedSHA256": publishedSHA, "baselineAssertions": baseline, "works": results}
	if stage == "observe-context" {
		report["domainExamples"] = observeDomainExamples(t, ctx, db, root)
	}
	b, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("GRAPH_PROBE_OUTPUT"), append(b, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
}

type probeExample struct {
	Work, Chapter, Tool, Query, Anchor, Question, Perspective string
	Cards                                                     []exploration.Card
}

func observeDomainExamples(t *testing.T, ctx context.Context, db *pgxpool.Pool, root string) []probeExample {
	t.Helper()
	const naruto, lunch, survival = "naruto-tv-2002", "kakashis-decision", "survival-test"
	const bebop, angels = "cowboy-bebop-tv", "ballad-of-fallen-angels"
	original, err := os.ReadFile(filepath.Join(root, "../../story-v2/golden.json"))
	if err != nil {
		t.Fatal(err)
	}
	var golden []struct{ ID, Question string }
	if err := json.Unmarshal(original, &golden); err != nil {
		t.Fatal(err)
	}
	index := slices.IndexFunc(golden, func(row struct{ ID, Question string }) bool { return row.ID == "bebop-awareness" })
	if index < 0 {
		t.Fatal("missing historical Bebop viewpoint question")
	}
	duel := golden[index].Question
	r07 := "菲和斯派克分别知道什么？"

	var results []probeExample
	for _, tc := range []struct {
		example            probeExample
		keys, perspectives []string
	}{
		{example: probeExample{Work: naruto, Chapter: lunch, Tool: "get_character_profile", Query: "鸣人", Anchor: "reading-episode-4"}, keys: []string{"naruto-goal"}},
		{example: probeExample{Work: naruto, Chapter: lunch, Tool: "get_relationship", Query: "佐助，鸣人", Anchor: "passage-shared-lunch"}, keys: []string{"feed-teammate"}},
		{example: probeExample{Work: naruto, Chapter: lunch, Tool: "get_character_decision", Query: "佐助", Anchor: "passage-shared-lunch"}, keys: []string{"share-lunch"}},
		{example: probeExample{Work: naruto, Chapter: lunch, Tool: "get_relationship", Query: "佐助，鸣人", Anchor: "reading-episode-2"}},
		{example: probeExample{Work: naruto, Chapter: lunch, Tool: "get_character_decision", Query: "佐助", Anchor: "reading-episode-2"}},
		{example: probeExample{Work: naruto, Chapter: survival, Tool: "get_character_state", Anchor: "passage-two-bells", Question: "鸣人知道什么？"},
			keys: []string{"announced-test"}, perspectives: []string{"naruto"}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-4", Question: r07},
			keys: []string{"faye-uninformed", "faye-pursues-bounty", "spike-summons"}, perspectives: []string{"faye", "spike"}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-4", Question: "What did Faye and Spike each know?"},
			perspectives: []string{"faye", "spike"}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-4", Question: duel},
			keys: []string{"faye-uninformed", "spike-summons"}, perspectives: []string{"faye", "spike"}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-3", Question: r07}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-4", Question: "菲和她分别知道什么？"}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-4", Question: "菲身边的他知道什么？"}},
		{example: probeExample{Work: bebop, Chapter: angels, Tool: "get_character_state", Anchor: "reading-episode-4", Question: "菲知道斯派克做了什么吗？", Perspective: "spike"}},
	} {
		result := tc.example
		version, chapter, err := exploration.ResolveVersion(ctx, db, result.Work, result.Chapter, "")
		if err != nil || chapter != result.Chapter {
			t.Fatal(result.Chapter, err)
		}
		result.Cards, err = exploration.LookupStoryAt(ctx, db, result.Work, result.Chapter, "", result.Tool, result.Query, version, result.Anchor,
			exploration.StoryScope{Question: result.Question, Perspective: result.Perspective})
		if err != nil || len(result.Cards) > 12 {
			t.Fatal(result, err)
		}
		if len(tc.keys) == 0 && len(tc.perspectives) == 0 && len(result.Cards) != 0 {
			t.Fatal("unexpected early or unauthorized result", result)
		}
		for _, key := range tc.keys {
			var id int64
			if err := db.QueryRow(ctx, "SELECT id FROM story_assertions WHERE version_id=$1 AND stable_key=$2 AND published_xid IS NOT NULL ORDER BY id DESC LIMIT 1", version, key).Scan(&id); err != nil {
				t.Fatal(key, err)
			}
			prefix := fmt.Sprintf("%s/%d/assertion/%d", result.Work, version, id)
			if !slices.ContainsFunc(result.Cards, func(card exploration.Card) bool { return card.ID == prefix || strings.HasPrefix(card.ID, prefix+"/") }) {
				t.Fatal("missing published assertion", key, result)
			}
		}
		var people []string
		for _, card := range result.Cards {
			if card.Perspective != "" && !slices.Contains(people, card.Perspective) {
				people = append(people, card.Perspective)
			}
		}
		if !slices.Equal(people, tc.perspectives) {
			t.Fatal("wrong character scopes", result, people, tc.perspectives)
		}
		t.Logf("%s anchor=%q query=%q question=%q cards=%d perspectives=%v", result.Tool, result.Anchor, result.Query, result.Question, len(result.Cards), people)
		results = append(results, result)
	}
	return results
}
