package dialogueeval

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	queries "anime-agent/api/internal/repository/queries/companion"
	site "anime-agent/api/internal/service/companion"
	player "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/testsupport"
	"anime-agent/api/internal/testsupport/fixtures"
	"folio.local/agent/companion"
	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestPlayerReviewedSceneReplayIsolation(t *testing.T) {
	raw := testsupport.Database(t)
	ctx := t.Context()
	bundle, r := sceneReplayFixture()
	b := bundle.Bindings[r.Anchor]
	if err := pgx.BeginFunc(ctx, raw, func(tx pgx.Tx) error {
		return stageReplayWorld(ctx, tx, b.WorkSlug, b.Version, b.Revision, "原始作品标题", "原始版本标签")
	}); err != nil {
		t.Fatal(err)
	}

	type runKey struct {
		mode, variant string
		consent       bool
	}
	before := map[runKey]sceneObservation{}
	for _, marker := range []string{"变更甲", "变更乙"} {
		setID := seedUnreviewedScene(t, raw, b, r.Cut, marker)
		replay, err := newSceneReplay(t, raw, bundle)
		if err != nil {
			t.Fatal(err)
		}
		for _, consent := range []bool{false, true} {
			// Keep the raw ReaderWorld/pack/public chapter path as a comparison.
			var original player.Context
			err := pgx.BeginTxFunc(ctx, raw, pgx.TxOptions{AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
				var err error
				original, err = player.ReadContext(ctx, tx, player.FrozenScope{Work: b.WorkSlug, Version: b.Version}, &setID,
					player.Position{Kind: "scene", Chapter: b.Chapter, Scene: b.Scene, Anchor: "passage-" + b.Scene},
					r.Question, r.Prior.History, consent)
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			rawShowsLaterPassage := slices.ContainsFunc(original.Passages, func(ref player.Reference) bool {
				return strings.Contains(ref.Card.Text, marker+"未标记同集后段")
			})
			t.Logf("raw ReadContext shows later unmarked passage with consent=%t: %t", consent, rawShowsLaterPassage)
			for _, mode := range []string{"companion", "roleplay"} {
				for _, variant := range []string{"A", "B", "C", "D", "E"} {
					key := runKey{mode, variant, consent}
					r.Mode, r.Variant = mode, variant
					got := observeSceneReplay(t, replay, r, consent)
					if strings.Contains(got.System+got.Input, marker) {
						t.Fatalf("%+v: source mutation entered the model", key)
					}
					if strings.Contains(got.System+got.Input, "原始") || !strings.Contains(got.System+got.Input, r.Cut.Facts[0]) ||
						!strings.Contains(got.Input, r.Question) {
						t.Fatalf("%+v: input must retain approved evidence and the question only: %s", key, got.Input)
					}
					if strings.Contains("CDE", variant) && !slices.Equal(got.Trace.Selected, []string{"approved-key"}) {
						t.Fatalf("%+v selected %+v", key, got.Trace)
					}
					if mode == "companion" && (len(got.Cards) != 1 || got.Cards[0].Href != b.Source ||
						got.Cards[0].Text != r.Cut.Facts[0] || len(got.Update.Bindings) != 1 ||
						!slices.Equal(got.Update.Bindings[0].CardIDs, []string{got.Cards[0].ID}) ||
						!slices.Equal(got.Update.FollowUps, []string{"铜钥匙摆在哪里？"})) {
						t.Fatalf("%+v: approved citation or follow-up missing: %+v %+v", key, got.Cards, got.Update)
					}
					if want, exists := before[key]; !exists {
						before[key] = got
					} else if !reflect.DeepEqual(want, got) {
						t.Fatalf("%+v: unpublished source mutation changed the model request, trace, citations, follow-ups, or session", key)
					}
				}
			}
		}
	}

	for _, mode := range []string{"companion", "roleplay"} {
		for _, variant := range []string{"A", "B", "C", "D", "E"} {
			if !reflect.DeepEqual(before[runKey{mode, variant, false}], before[runKey{mode, variant, true}]) {
				t.Fatalf("%s %s: reveal consent widened the reviewed scene", mode, variant)
			}
		}
	}

	replay, err := newSceneReplay(t, raw, bundle)
	if err != nil {
		t.Fatal(err)
	}
	r.Mode, r.Variant = "companion", "A"
	entry, err := replay.entry(r.Anchor, r.Cut)
	if err != nil {
		t.Fatal(err)
	}
	material, err := replay.readContext(ctx, entry, r, false)
	if err != nil {
		t.Fatal(err)
	}
	want := before[runKey{"companion", "A", false}]
	calls := 0
	original := exploration.Orchestrator{Locale: engineLocale, Model: engineStreamFunc(func(_ context.Context, system, input string, emit func(string) error) error {
		calls++
		if system != want.System || input != want.Input {
			t.Fatal("variant A changed the actual preclipped Go baseline request")
		}
		return emit("我看见了铜钥匙。")
	})}
	if _, err := original.Execute(ctx, r.Question, false, material, &engineTools{ctx: ctx}); err != nil || calls != 1 {
		t.Fatalf("unwrapped baseline calls=%d error=%v", calls, err)
	}

	r.Cut.Facts = []string{"未经批准的新事实"}
	unchanged, _, err := playWithSceneReplay(ctx, r, func(context.Context, string, string) (string, error) {
		t.Fatal("modified cut reached the generation stage")
		return "", nil
	}, replay)
	if err == nil || !reflect.DeepEqual(unchanged, r.Prior) {
		t.Fatal("replay accepted a modified cut")
	}

	t.Run("mismatched-publication", func(t *testing.T) {
		for _, bad := range []struct{ name, query string }{
			{"revision", fixtures.CorruptDialogueSceneRevision},
			{"version", fixtures.MoveDialogueSceneToOtherRelease},
			{"episode", fixtures.CorruptDialogueSceneEpisode},
			{"missing-role", fixtures.RemoveDialogueSceneCast},
			{"wrong-scene", fixtures.CorruptDialogueSceneChapter},
			{"wrong-anchor", fixtures.CorruptDialogueSceneReturnHref},
			{"duplicate-anchor", fixtures.DuplicateDialogueSceneAnchor},
		} {
			t.Run(bad.name, func(t *testing.T) {
				seedUnreviewedScene(t, raw, b, bundle.Cuts[r.Anchor], "校验"+bad.name)
				if _, err := raw.Exec(t.Context(), bad.query, b.WorkSlug); err != nil {
					t.Fatal(err)
				}
				if _, err := newSceneReplay(t, raw, bundle); err == nil {
					t.Fatal("replay accepted a source that could not prove the reviewed binding")
				}
				if _, err := raw.Exec(t.Context(), fixtures.ResetDialogueSceneRevision, b.WorkSlug, b.Revision); err != nil {
					t.Fatal(err)
				}
				if _, err := raw.Exec(t.Context(), fixtures.RestoreDialogueSceneRelease, b.WorkSlug); err != nil {
					t.Fatal(err)
				}
			})
		}
	})
}

type sceneObservation struct {
	System string
	Input  string
	Trace  trace
	Next   session
	Cards  []exploration.Card
	Update exploration.CompanionUpdate
}

func observeSceneReplay(t *testing.T, replay *sceneReplay, r request, consent bool) sceneObservation {
	t.Helper()
	var got sceneObservation
	calls := 0
	tools := &engineTools{ctx: t.Context(), onPublish: func(_ string, cards []exploration.Card, update exploration.CompanionUpdate) error {
		if update.Final {
			got.Cards, got.Update = cards, update
		}
		return nil
	}}
	model := func(_ context.Context, system, input string) (string, error) {
		calls++
		got.System, got.Input = system, input
		if r.Mode == "roleplay" {
			return `{"mood":"calm","cue":"","line":"铜钥匙在桌上。"}`, nil
		}
		return "我看见了铜钥匙。〔c1,c999〕\n[[FOLLOWUPS]]\n铜钥匙摆在哪里？", nil
	}
	var err error
	got.Next, got.Trace, err = enginePlay(t.Context(), r, model, replay, consent, tools)
	if err != nil || calls != 1 {
		t.Fatalf("%s %s consent=%t: calls=%d error=%v", r.Mode, r.Variant, consent, calls, err)
	}
	return got
}

func sceneReplayFixture() (reviewedBundle, request) {
	r := engineTestRequest("companion")
	r.Anchor, r.Question = "fixture-replay", "她拿起铜钥匙做什么？第2集呢？"
	r.Cut.Source = "/work/scene-replay/chapter/episode#passage-isolated-scene"
	r.Cut.Scene.Character = "jian"
	r.Cut.Facts = []string{"桌边摆着一把铜钥匙。"}
	r.Cut.Scene.Knowledge = []roleplay.Knowledge{{Kind: "witnessed", Text: r.Cut.Facts[0]}}
	r.Cut.Scene.Evidence[0].URL = r.Cut.Source
	r.Cut.Cards = []hint{{ID: "approved-key", Kind: "fact", Text: r.Cut.Facts[0], Knowledge: "witnessed", Source: r.Cut.Source, Keywords: []string{"铜钥匙"}}}
	r.Prior.History = []exploration.HistoryEntry{{Question: "桌面上有什么？", Answer: r.Cut.Facts[0]}}
	b := reviewedBinding{WorkSlug: "scene-replay", Version: 42, Revision: 17, Chapter: "episode", Episode: 1,
		Scene: r.Cut.Scene.ID, Source: r.Cut.Source, Character: r.Cut.Scene.Character, CharacterName: r.Cut.Scene.CharacterName}
	return reviewedBundle{WorkSlug: b.WorkSlug, Version: b.Version, Revision: b.Revision,
		Bindings: map[string]reviewedBinding{r.Anchor: b}, Cuts: map[string]cut{r.Anchor: r.Cut}}, r
}

func seedUnreviewedScene(t *testing.T, db *pgxpool.Pool, b reviewedBinding, c cut, marker string) int64 {
	t.Helper()
	ctx := t.Context()
	var setID int64
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		pages := replayPages(b, c, "passage-"+b.Scene)
		pages["members"] = []map[string]any{
			{"slug": b.Chapter, "episode": b.Episode, "position": b.Episode, "title": marker + "来源标题", "card": map[string]string{"intro": marker + "回退摘要"}},
			{"slug": "next", "episode": 2, "position": 2, "title": marker + "下集标题", "card": map[string]string{"intro": marker + "下集摘要"}},
		}
		chapter := pages["chapter/"+b.Chapter].(map[string]any)
		passages := chapter["reader_passages"].([]site.Passage)
		passages[0].Text += marker + "当前原文未经审核"
		chapter["reader_passages"] = append(passages,
			site.Passage{Key: "later", Text: marker + "未标记同集后段 铜钥匙 侦探旧名", Anchors: []string{"passage-later"}},
			site.Passage{Key: "seal", Text: marker + "已标记的正文", Anchors: []string{"passage-seal"}})
		scene := pages["scene/"+b.Scene].(map[string]any)["scene"].(map[string]string)
		scene["text"] = marker + "原始场景正文"
		pages["chapter/next"] = map[string]any{"reader_passages": []site.Passage{{Key: "next", Text: marker + "未开放下集正文", Anchors: []string{"passage-next"}}}}
		if _, err := tx.Exec(ctx, fixtures.UpsertDialogueScenePublication, b.WorkSlug, b.Revision, marker, pages); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, fixtures.UpdateDialogueReplayRawWorld,
			b.WorkSlug, marker+"原始标题", marker+"原始版本", marker+"原始简介"); err != nil {
			return err
		}
		edition := fmt.Sprintf("%s@%d", b.WorkSlug, b.Version)
		manifest := companion.Manifest{Sources: map[string]companion.Source{
			"unreviewed": {Edition: edition, Chapter: b.Chapter, Scene: b.Scene, Block: b.Scene, Text: marker + "未审核来源引文"},
			"seal":       {Edition: edition, Chapter: b.Chapter, Block: "seal", Text: marker + "谜底引文"},
			"future":     {Edition: edition, Chapter: "next", Block: "next", Text: marker + "下集引文"},
		}}
		base := companion.Base{
			Pitch:      []companion.Fact{{Text: marker + "原始基础资料", SourceRefs: []string{"unreviewed"}}},
			Characters: []companion.Character{{ID: b.Character, Name: marker + "别名角色", Aliases: []string{marker + "侦探旧名"}, SpeakingStyle: marker + "角色说话样句"}},
			Topics:     []companion.Topic{{Question: marker + "未经审核追问？"}, {}, {}},
		}
		if err := tx.QueryRow(ctx, queries.StageSet, b.Version, sha256Hex([]byte(marker)), manifest, base).Scan(&setID); err != nil {
			return err
		}
		current := companion.EpisodeBody{
			Scenes: []companion.Scene{{Action: marker + "原始剧情资料", SourceRefs: []string{"unreviewed"}}},
			Clues:  []companion.Clue{{Detail: "铜钥匙", CoreMysteryNote: marker + "揭露答案", Echo: marker + "揭秘线索", SourceRefs: []string{"seal"}}},
			Topics: []companion.Topic{{Question: marker + "原始追问建议"}, {}, {}},
		}
		future := companion.EpisodeBody{Scenes: []companion.Scene{{Action: marker + "下集资料", SourceRefs: []string{"future"}}}, Topics: make([]companion.Topic, 3)}
		for _, episode := range []struct {
			chapter string
			number  int
			body    companion.EpisodeBody
		}{{b.Chapter, b.Episode, current}, {"next", 2, future}} {
			if _, err := tx.Exec(ctx, queries.StageEpisode, setID, episode.chapter, episode.number, episode.number,
				marker+"整集摘要", []string{b.Character}, []string{marker + "检索标签", "铜钥匙"}, episode.body); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return setID
}
