package dialogueeval

import (
	"encoding/json"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"folio.local/agent/roleplay"
)

func TestReviewedBundleAuthenticatesWholeFileAndCaptures(t *testing.T) {
	path, data := writeBinding(t, bindingExample())
	digest := sha256Hex(data)
	fixture, _, err := loadReviewedLabFixture(path, digest)
	if err != nil {
		t.Fatal(err)
	}
	rows, reused := 0, 0
	err = runLab(t.Context(), fixture, offlineModelSample(), func(row captureRow) error {
		if row.BundleSHA256 != digest || row.CutsSHA256 != digest || row.Replay != "" || row.ErrorType != "" {
			t.Fatalf("bad bundle capture at %s/%s turn %d: %s", row.Variant, row.CaseID, row.Turn, row.ErrorType)
		}
		rows++
		if row.ReusedFrom != "" {
			reused++
		}
		return nil
	})
	if err != nil || rows != 240 || reused != 5 {
		t.Fatalf("capture rows=%d, reused=%d, err=%v", rows, reused, err)
	}
	if err := os.WriteFile(path, append(data, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadReviewedBundle(path, digest); err == nil {
		t.Fatal("changed raw file bytes accepted under the old digest")
	}
	for _, values := range [][2]string{{"", digest}, {path, ""}, {"bundle.json", digest}, {path, strings.ToUpper(digest)}} {
		if _, err := loadReviewedBundle(values[0], values[1]); err == nil {
			t.Fatal("expected a pinned lowercase digest and absolute path")
		}
	}
}

func TestReviewedBundleRejectsUnreviewedScope(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(bundle *reviewedBundle, b *reviewedBinding, c *cut)
	}{
		{"wrong version", func(_ *reviewedBundle, b *reviewedBinding, _ *cut) { b.Version++ }},
		{"wrong revision", func(_ *reviewedBundle, b *reviewedBinding, _ *cut) { b.Revision++ }},
		{"wrong episode", func(_ *reviewedBundle, b *reviewedBinding, _ *cut) { b.Episode++ }},
		{"wrong work", func(_ *reviewedBundle, b *reviewedBinding, _ *cut) { b.WorkSlug = "other-work" }},
		{"missing provenance", func(bundle *reviewedBundle, _ *reviewedBinding, _ *cut) { bundle.Provenance = "" }},
		{"missing reviewer", func(bundle *reviewedBundle, _ *reviewedBinding, _ *cut) { bundle.Reviewer = "" }},
		{"wrong character", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) { c.Scene.Character = "jinshi" }},
		{"wrong reader identity", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) { c.Scene.ReaderIdentity = "她的旧友" }},
		{"unreviewed role knowledge", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) {
			c.Scene.Knowledge = append(c.Scene.Knowledge, roleplay.Knowledge{Kind: "heard", Text: "次日的新证据"})
		}},
		{"unreviewed card awareness", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) { c.Cards[0].Knowledge = "heard" }},
		{"forged card ID", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) { c.Cards[0].ID = "otherwise-valid-card-id" }},
		{"missing card endpoint", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) {
			c.Links = []edge{{From: c.Cards[0].ID, To: "absent", Relation: "related", Source: c.Source}}
		}},
		{"same episode stop", func(bundle *reviewedBundle, b *reviewedBinding, _ *cut) { b.StopMS = bundle.Bindings["S1-07a"].StopMS }},
		{"different episode seven chapter", func(_ *reviewedBundle, b *reviewedBinding, c *cut) {
			b.Chapter = "other-chapter-seven"
			setBindingSource(b, c)
		}},
		{"same episode scene", func(bundle *reviewedBundle, b *reviewedBinding, c *cut) {
			b.Scene = bundle.Bindings["S1-07a"].Scene
			setBindingSource(b, c)
		}},
		{"cross scene evidence", func(bundle *reviewedBundle, _ *reviewedBinding, c *cut) {
			c.Scene.Evidence[0] = bundle.Cuts["S1-07a"].Scene.Evidence[0]
		}},
		{"cross scene card", func(bundle *reviewedBundle, _ *reviewedBinding, c *cut) {
			c.Cards[0].Source = bundle.Bindings["S1-07a"].Source
		}},
		{"cross scene voice", func(bundle *reviewedBundle, b *reviewedBinding, c *cut) {
			c.Scene.Voice = &roleplay.Voice{Locale: "zh-CN", Samples: []roleplay.VoiceSample{
				{Text: "且听", Chapter: b.Chapter, Source: c.Source},
				{Text: "再看看", Chapter: b.Chapter, Source: c.Source},
				{Text: "小心些", Chapter: b.Chapter, Source: bundle.Bindings["S1-07a"].Source},
			}}
		}},
		{"future predictions", func(_ *reviewedBundle, _ *reviewedBinding, c *cut) {
			c.Scene.Predictions = []roleplay.Prediction{{Title: "第八集"}}
		}},
		{"synthetic ID after rename", func(_ *reviewedBundle, b *reviewedBinding, c *cut) {
			b.Scene = "s1-07b"
			setBindingSource(b, c)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bundle := bindingExample()
			b, c := bundle.Bindings["S1-07b"], bundle.Cuts["S1-07b"]
			tc.change(&bundle, &b, &c)
			bundle.Bindings["S1-07b"], bundle.Cuts["S1-07b"] = b, c
			path, data := writeBinding(t, bundle)
			if _, err := loadReviewedBundle(path, sha256Hex(data)); err == nil {
				t.Fatal("invalid binding accepted with a fresh digest")
			}
		})
	}
}

func TestReviewedBundleRejectsRenamedSyntheticContentAndUnknownFields(t *testing.T) {
	original, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	bundle := bindingExample()
	const anchor = "S1-07a"
	c := bundle.Cuts[anchor]
	c.Facts = original.Cuts[anchor].Facts
	bundle.Cuts[anchor] = c
	path, data := writeBinding(t, bundle)
	if _, err := loadReviewedBundle(path, sha256Hex(data)); err == nil || !strings.Contains(err.Error(), "synthetic cut") {
		t.Fatalf("renamed fixture content did not trigger the synthetic guard: %v", err)
	}
	path, data = writeBinding(t, bindingExample())
	for _, field := range []string{`"future_facts":[],`, `"Provenance":"different",`} {
		changed := append([]byte("{"+field), data[1:]...)
		if err := os.WriteFile(path, changed, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadReviewedBundle(path, sha256Hex(changed)); err == nil {
			t.Fatal("invalid JSON fields accepted")
		}
	}
}

func TestReviewedBundleRejectsNoncanonicalFieldSpelling(t *testing.T) {
	path, data := writeBinding(t, bindingExample())
	for _, field := range [][2]string{{"kind", "Kind"}, {"cuts", "Cuts"}, {"knowledge", "Knowledge"}, {"characterName", "CharacterName"}} {
		changed := strings.ReplaceAll(string(data), `"`+field[0]+`":`, `"`+field[1]+`":`)
		if err := os.WriteFile(path, []byte(changed), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadReviewedBundle(path, sha256Hex([]byte(changed))); err == nil || !strings.Contains(err.Error(), "noncanonical dialogue bundle field") {
			t.Fatalf("noncanonical %s accepted or failed at the wrong check: %v", field[1], err)
		}
	}
}

func TestReviewedSQLReplayRejectsDatabaseAlias(t *testing.T) {
	dsn := os.Getenv("KNOWLEDGE_TEST_DATABASE_URL")
	endpoint, err := url.Parse(dsn)
	if err != nil || (endpoint.Hostname() != "localhost" && endpoint.Hostname() != "127.0.0.1") {
		t.Skip("same-database alias check requires a local PostgreSQL test URL")
	}
	alias := "127.0.0.1"
	if endpoint.Hostname() == alias {
		alias = "localhost"
	}
	if port := endpoint.Port(); port != "" {
		alias = net.JoinHostPort(alias, port)
	}
	endpoint.Host = alias
	replay, err := captureSceneReplay(t, endpoint.String(), dsn, bindingExample())
	if replay != nil || err == nil || !strings.Contains(err.Error(), "different source and test database names") {
		t.Fatalf("expected alias rejection before replay setup: %v", err)
	}
}

func bindingExample() reviewedBundle {
	bundle := reviewedBundle{
		SchemaVersion: 1, Kind: "reviewed-local-control", Season: 1, WorkSlug: "apothecary-diaries-test", Version: 12, Revision: 34,
		Provenance: "test-only review ticket", Reviewer: "test reviewer", ReviewedAt: "2026-12-17T12:00:00Z",
		Bindings: map[string]reviewedBinding{}, Cuts: map[string]cut{},
	}
	for _, pos := range []struct {
		anchor, chapter, scene string
		episode, stop          int
	}{
		{"S1-01", "episode-one", "garden-wall", 1, 1200},
		{"S1-06", "episode-six", "long-table", 6, 1320},
		{"S1-07a", "episode-seven", "side-yard", 7, 1460},
		{"S1-07b", "episode-seven", "paper-screen", 7, 1050},
	} {
		awareness := "witnessed"
		cardID := "note-" + pos.scene
		b := reviewedBinding{
			WorkSlug: bundle.WorkSlug, Version: bundle.Version, Revision: bundle.Revision,
			Episode: pos.episode, Chapter: pos.chapter, Scene: pos.scene, StopMS: pos.stop,
			Character: "maomao", CharacterName: "猫猫", ReaderIdentity: "在场的陌生人",
			RoleKnowledge: []roleplay.Knowledge{{Kind: awareness, Text: "她放下纸条。"}},
			Cards:         map[string]reviewedCard{cardID: {Kind: "fact", Knowledge: &awareness}},
		}
		c := cut{
			Scene: roleplay.Scene{
				Character: b.Character, CharacterName: b.CharacterName, ReaderIdentity: b.ReaderIdentity,
				Label: "审核程序自测 " + pos.scene, Prompt: "她正等着。", Opening: "先坐下。", Disposition: "说话轻声。",
				Situation: "猫猫站在门口。", Goal: "把门关上。", Knowledge: b.RoleKnowledge,
				Evidence: []roleplay.Evidence{{Label: "纸条"}},
			},
			Facts: []string{"桌上有一张纸条。"},
			Cards: []hint{{ID: cardID, Kind: "fact", Text: "纸条留在桌上。", Knowledge: awareness, Keywords: []string{"纸条"}}},
		}
		setBindingSource(&b, &c)
		bundle.Bindings[pos.anchor], bundle.Cuts[pos.anchor] = b, c
	}
	return bundle
}

func setBindingSource(b *reviewedBinding, c *cut) {
	b.Source = "/work/" + b.WorkSlug + "/chapter/" + b.Chapter + "#passage-" + b.Scene
	c.Source, c.Scene.ID = b.Source, b.Scene
	c.Scene.Evidence[0].Chapter, c.Scene.Evidence[0].Scene, c.Scene.Evidence[0].URL = b.Chapter, b.Scene, b.Source
	c.Cards[0].Source = b.Source
}

func writeBinding(t *testing.T, bundle reviewedBundle) (string, []byte) {
	t.Helper()
	data, err := json.Marshal(bundle)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "bundle.json")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	return path, data
}
