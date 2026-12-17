package dialogueeval

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	queries "anime-agent/api/internal/repository/queries/companion"
	player "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/testsupport"
	fixtures "anime-agent/api/internal/testsupport/fixtures"
	"anime-agent/api/internal/testsupport/knowledge"
	"folio.local/agent/companion"
	"github.com/jackc/pgx/v5"
)

// The publication and history below are synthetic. ReadContext, its SQL, and
// the companion prompt builder run normally against the isolated Player schema.
func TestPlayerReadContextCompanionVisibility(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	scope := player.FrozenScope{Work: "tidepost"}
	var revision int64
	if err := db.QueryRow(ctx, fixtures.WorldRevision).Scan(&scope.Version, &revision); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CopyFrom(ctx, pgx.Identifier{"site_knowledge_heads"}, []string{"work", "market", "revision", "digest", "pages"},
		pgx.CopyFromRows([][]any{{scope.Work, "cn", revision, "dialogue-visibility-fixture", contextFixturePages}})); err != nil {
		t.Fatal(err)
	}
	edition := fmt.Sprintf("%s@%d", scope.Work, scope.Version)
	manifest := companion.Manifest{Sources: map[string]companion.Source{
		"seen":   {Edition: edition, Chapter: "fixture-first", Scene: "opening", Block: "opening", Text: "可见引文"},
		"secret": {Edition: edition, Chapter: "fixture-first", Scene: "ending", Block: "ending", Text: "密封引文"},
		"future": {Edition: edition, Chapter: "fixture-next", Block: "next", Text: "跨章引文"},
	}}
	var packID int64
	if err := db.QueryRow(ctx, queries.StageSet, scope.Version, strings.Repeat("a", 64), manifest, `{
		"pitch":[{"text":"可见基础资料","source_refs":["seen"]},{"text":"跨章基础资料","source_refs":["future"]}],
		"topics":[{},{},{}]
	}`).Scan(&packID); err != nil {
		t.Fatal(err)
	}
	for _, episode := range []struct {
		chapter, summary, body string
		number                 int
	}{
		{"fixture-first", "密封整章摘要", `{
			"clues":[{"detail":"铜钥匙","core_mystery_note":"蓝纸谜底","echo":"密封线索回声","source_refs":["secret"]}],
			"scenes":[{"action":"可见剧情包","source_refs":["seen"]},{"action":"密封剧情包","source_refs":["secret"]}],
			"topics":[{},{},{}]
		}`, 1},
		{"fixture-next", "跨章整章摘要", `{"scenes":[{"action":"跨章剧情包","source_refs":["future"]}],"topics":[{},{},{}]}`, 2},
	} {
		if _, err := db.Exec(ctx, queries.StageEpisode, packID, episode.chapter, episode.number, episode.number,
			episode.summary, []string{}, []string{}, episode.body); err != nil {
			t.Fatal(err)
		}
	}

	position := player.Position{Kind: "scene", Chapter: "fixture-first", Scene: "opening", Anchor: "passage-opening"}
	question := "她拿起铜钥匙是为什么？可以对照第2集吗？"
	history := []player.HistoryEntry{
		{Question: "可见历史问题", Answer: "可见历史回答"},
		{Question: "密封历史问题", Answer: "之前提到了蓝纸谜底"},
	}
	for _, c := range []struct {
		name    string
		consent bool
	}{{"before-reveal", false}, {"after-reveal-consent", true}} {
		t.Run(c.name, func(t *testing.T) {
			var material player.Context
			err := pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
				var err error
				material, err = player.ReadContext(ctx, tx, scope, &packID, position, question, history, c.consent)
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			if material.PackMiss || len(material.Episodes) != 1 || material.Episodes[0].Chapter != position.Chapter {
				t.Fatal("ReadContext did not resolve exactly the visible episode pack")
			}
			wantHistory := history[:1]
			if c.consent {
				wantHistory = history
			}
			if !slices.Equal(material.History, wantHistory) {
				t.Errorf("ReadContext history = %v, want %v", material.History, wantHistory)
			}
			if !slices.ContainsFunc(material.Sources, func(ref player.Reference) bool {
				return ref.Ref == "seen" && strings.HasSuffix(ref.Card.Href, "#passage-opening")
			}) {
				t.Fatal("ReadContext did not resolve the visible source to the published passage anchor")
			}
			for _, ref := range material.Sources {
				if ref.Ref == "future" || (!c.consent && ref.Ref == "secret") {
					t.Errorf("ReadContext exposed source %q", ref.Ref)
				}
			}
			var prompt string
			calls := 0
			result, _, err := playCompanion(ctx, request{Mode: "companion", Variant: "A", Question: question, Prior: session{History: history}}, material,
				func(_ context.Context, system, input string) (string, error) {
					calls++
					prompt = system + "\n" + input
					return "我看到了那把铜钥匙。", nil
				})
			if err != nil || calls != 1 || len(result.History) != len(history)+1 {
				t.Fatalf("companion calls=%d history=%d error=%v", calls, len(result.History), err)
			}
			for _, marker := range []string{"可见基础资料", "可见剧情包", "可见焦点", "可见正文", "可见历史问题", "可见历史回答", `"detail":"铜钥匙"`} {
				if !strings.Contains(prompt, marker) {
					t.Errorf("visible marker %q missing from model input", marker)
				}
			}
			if strings.Contains(prompt, "跨章") || strings.Contains(prompt, "fixture-next") {
				t.Error("future chapter material reached the model")
			}
			if strings.Contains(prompt, "密封备用摘要") || strings.Contains(prompt, "密封焦点") {
				t.Error("model input included the fallback summary or a non-focused scene")
			}
			for _, marker := range []string{"蓝纸谜底", "密封整章摘要", "密封线索回声", "密封剧情包", "密封正文", "密封历史问题"} {
				if strings.Contains(prompt, marker) != c.consent {
					t.Errorf("model input visibility for %q did not match reveal consent (%t)", marker, c.consent)
				}
			}
			if !c.consent {
				// Record whether scene focus alone excludes an untagged later passage.
				t.Logf("later same-chapter passage with no reveal metadata reaches the model: %t", strings.Contains(prompt, "同章后段无标记正文"))
			}
		})
	}
}

const contextFixturePages = `{
	"members":[
		{"slug":"fixture-first","episode":1,"position":1,"title":"合成第一章","card":{"intro":"密封备用摘要"}},
		{"slug":"fixture-next","episode":2,"position":2,"title":"跨章标题","card":{"intro":"跨章备用摘要"}}
	],
	"chapter/fixture-first":{"reader_passages":[
		{"key":"opening","anchors":["passage-opening"],"text":"可见正文"},
		{"key":"ending","anchors":["passage-ending"],"text":"密封正文"},
		{"key":"postscript","anchors":["passage-postscript"],"text":"同章后段无标记正文"}
	]},
	"chapter/fixture-next":{"reader_passages":[{"key":"next","text":"跨章正文"}]},
	"scene/opening":{"chapter":{"slug":"fixture-first"},"scene":{"slug":"opening","text":"可见焦点"}},
	"scene/ending":{"chapter":{"slug":"fixture-first"},"scene":{"slug":"ending","text":"密封焦点"}}
}`
