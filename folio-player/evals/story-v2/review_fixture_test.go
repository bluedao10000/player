package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"anime-agent/api/internal/service/story"
	"github.com/jackc/pgx/v5/pgxpool"
)

// This test is overlaid onto the knowledge CLI only for the isolated benchmark.
// The approved file fingerprint records the independent editorial decision. A changed
// claim, evidence key, disclosure point, or point of view needs a fresh review.
func TestReviewedStorySample(t *testing.T) {
	approval := "5867c3f90f18051edf52ce3e547ff619554a5fea09fc939d3076254398311ac7"
	root := os.Getenv("STORY_FIXTURE_DIR")
	name := "candidates.json"
	revisions := os.Getenv("STORY_REVIEW_REVISION") == "1"
	if revisions {
		name = "revisions.json"
		approval = "9038de76b1b5ae4cdc7a3360fb06f2236f31525b3e1c5d09dab15bd4602d97ad"
	}
	in, err := os.ReadFile(filepath.Join(root, name))
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(in)) != approval {
		t.Fatal("unreviewed candidate file")
	}
	var rows []struct {
		Work, Chapter, Key, Domain, Subject, Predicate, Object, Text, AssertionType, Reveal string
		Evidence                                                                            []string
		Awareness                                                                           map[string]string
	}
	if err := json.Unmarshal(in, &rows); err != nil {
		t.Fatal(err)
	}
	const publicDigest = "1270730cd1dba066f71dc482dd7ec12400ac4d240dbdb8ef805403e18656899e"
	public, err := os.ReadFile(filepath.Join(root, "published.json"))
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(public)) != publicDigest {
		t.Fatal("unreviewed source snapshot")
	}
	var corpus map[string]struct {
		Chapters map[string]struct {
			Episode  *int
			Passages map[string]struct {
				Text      string
				Citations []struct{ URL, Locator string }
			}
		}
	}
	if err := json.Unmarshal(public, &corpus); err != nil {
		t.Fatal(err)
	}
	dsn, err := url.Parse(os.Getenv("DATABASE_URL"))
	if err != nil || (dsn.Hostname() != "localhost" && dsn.Hostname() != "127.0.0.1" && dsn.Hostname() != "::1") || dsn.Query().Get("search_path") != "story_benchmark" {
		t.Fatal("use the isolated local schema")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, dsn.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var ns string
	if err := db.QueryRow(ctx, "SELECT current_schema()").Scan(&ns); err != nil || ns != "story_benchmark" {
		t.Fatal("wrong schema")
	}
	for _, row := range rows {
		var raw []byte
		err := db.QueryRow(ctx, `SELECT d.payload FROM story_revision_details d JOIN published_worlds w ON w.version_id=d.version_id
      JOIN knowledge_source_versions v ON v.id=w.version_id JOIN knowledge_sources s ON s.id=v.source_id
      WHERE w.slug=$1 AND s.name='benchmark-'||w.slug AND d.stable_key=$2 AND d.body=$3 AND d.rejected_at IS NULL`, row.Work, row.Key, row.Text).Scan(&raw)
		if err != nil {
			t.Fatalf("%s: %v", row.Key, err)
		}
		var have story.Assertion
		if err = json.Unmarshal(raw, &have); err != nil {
			t.Fatal(err)
		}
		if have.Text != row.Text || have.Domain != row.Domain || have.Subject != row.Subject || have.Predicate != row.Predicate || have.Object != row.Object || have.AssertionType != row.AssertionType || have.Provenance.Source != "editorial:folio/story-v2/public-reader-sample" {
			t.Fatal("candidate changed", row.Key)
		}
		sample := corpus[row.Work].Chapters[row.Chapter]
		confidence := 1.0
		if row.AssertionType == "interpretation" {
			confidence = 0.8
		}
		if len(have.Links) != 0 || len(have.AwarenessStoryFrom) != 0 || have.Confidence != confidence || have.StoryFrom != nil || have.StoryTo != nil || have.NarrativeOrder != nil || !reflect.DeepEqual(have.ReleaseOrder, sample.Episode) || have.Provenance.Model != "" || have.Provenance.PromptVersion != "" || (have.Supersedes != 0) != revisions {
			t.Fatal("reviewed metadata changed", row.Key)
		}
		if revisions {
			var expected bool
			err := db.QueryRow(ctx, `SELECT EXISTS (SELECT FROM story_revision_details p WHERE p.id=$1 AND p.version_id=$2 AND p.stable_key=$3 AND p.published_xid IS NOT NULL AND p.supersedes IS NULL AND p.body=$4)`, have.Supersedes, have.Version, have.Key, "两人离开时，斯派克已经拿到一瓶药；后来他拿它作饵，安排了另一笔交易。").Scan(&expected)
			if err != nil || !expected {
				t.Fatal("unexpected previous published assertion", row.Key, err)
			}
		}
		passage := func(ref story.Ref) string {
			if ref.Chapter != row.Chapter {
				t.Fatal("chapter changed", row.Key)
			}
			key := strings.TrimPrefix(strings.TrimPrefix(ref.Key, "evidence/"), "block/")
			expectedKey := "evidence/" + key
			record, ok := sample.Passages[key]
			if !ok {
				t.Fatal("unknown source passage", key)
			}
			var labels []string
			for _, cite := range record.Citations {
				labels = append(labels, cite.URL+" · "+cite.Locator)
			}
			slices.Sort(labels)
			source := strings.Join(labels, " / ")
			if sample.Episode == nil {
				expectedKey = "evidence/block/" + key
				source += " · " + row.Chapter + "/" + key
			}
			if ref.Key != expectedKey || ref.Digest != story.Digest(record.Text, source) {
				t.Fatal("source text/locator or evidence type changed", row.Key, key)
			}
			return key
		}
		var keys []string
		for _, ref := range have.Evidence {
			keys = append(keys, passage(ref))
		}
		seen := map[string]string{}
		for role, ref := range have.Awareness {
			seen[role] = passage(ref)
		}
		if !reflect.DeepEqual(keys, row.Evidence) || passage(have.Reveal) != row.Reveal || !reflect.DeepEqual(seen, row.Awareness) {
			t.Fatal("evidence, disclosure or point of view changed", row.Key)
		}
		if err := story.Verify(ctx, db, have.ID, "astra-independent-review", "逐段核对已发布原文、断言类型及角色获知范围；批准样板 "+approval); err != nil {
			t.Fatal(row.Key, err)
		}
		if err := story.Publish(ctx, db, have.ID, "story-benchmark-release"); err != nil {
			t.Fatal(row.Key, err)
		}
	}
	t.Logf("%d independently reviewed assertions in %s", len(rows), ns)
}
