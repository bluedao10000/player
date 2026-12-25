package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	q "folio.local/apps/api/content/internal/repository/queries/companion"
	"folio.local/apps/api/content/internal/service/companion"
	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/testsupport"
)

type packTestModel func(context.Context, string, string, func(string) error) error

func (f packTestModel) Stream(ctx context.Context, in, data string, emit func(string) error) error {
	return f(ctx, in, data, emit)
}

func TestCompanionBuildActivateResumeAndVerify(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if err := (knowledge.Catalog{Files: testsupport.WorldFiles}).Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	var w packWork
	if err := db.QueryRow(ctx, q.Inventory, "tidepost").Scan(&w.Slug, &w.Version, &w.Title, &w.Edition, &w.Origin, &w.Season, &w.Year); err != nil {
		t.Fatal(err)
	}
	material, err := localPackSnapshot(ctx, db, w)
	if err != nil {
		t.Fatal(err)
	}
	if len(material.Members) < 2 {
		t.Fatalf("expected published fixture chapters: %+v", material.Members)
	}
	schemas, err := compilePackSchemas()
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	var repaired atomic.Bool
	var failing atomic.Bool
	failing.Store(true)
	model := packTestModel(func(_ context.Context, system, input string, emit func(string) error) error {
		calls.Add(1)
		if strings.HasPrefix(system, judgePrompt) || system == batchTopicPrompt {
			return emit(`{"ok":true,"issues":[]}`)
		}
		var payload struct {
			Input struct {
				Sources map[string]companion.Source
				Chapter chapterSummary
			}
			Repair string
		}
		if err := json.Unmarshal([]byte(input), &payload); err != nil {
			return err
		}
		var candidates []string
		for key, s := range payload.Input.Sources {
			if system == basePrompt && s.Chapter == "" || system == episodePrompt && s.Chapter == payload.Input.Chapter.Chapter {
				candidates = append(candidates, key)
			}
		}
		slices.Sort(candidates)
		if len(candidates) == 0 {
			return fmt.Errorf("no cited fixture material")
		}
		refs := []string{candidates[0]}
		var data any
		if system == basePrompt {
			var slugs []string
			for _, m := range material.Members[:2] {
				slugs = append(slugs, m.Chapter)
			}
			data = companion.Base{
				Pitch: []companion.Fact{{ID: "pitch", Text: "港口的夜班邮差", SourceRefs: refs}}, Tone: "海风里的悬念",
				WorldHooks: []companion.Fact{{ID: "hook", Text: "信要送往渡口", SourceRefs: refs}}, Predecessors: []companion.Predecessor{},
				Characters: []companion.Character{}, HighlightEpisodes: slugs, Production: []companion.ProductionFact{}, Applicability: "原创短篇",
				Topics: []companion.Topic{{Question: "夜班邮差有什么招牌动作？", ItemIDs: []string{"pitch"}}, {Question: "渡口为什么非去不可？", ItemIDs: []string{"hook"}}, {Question: "海风和信封怎么一起带出悬念？", ItemIDs: []string{"pitch", "hook"}}},
			}
		} else {
			ch := payload.Input.Chapter
			if ch.Chapter == material.Members[len(material.Members)-1].Chapter && failing.Load() {
				return emit(`{}`)
			}
			if ch.Chapter == material.Members[0].Chapter && payload.Repair == "" && !repaired.Swap(true) {
				return emit(`{"summary":"无因果链"}`)
			}
			data = companion.Episode{Summary: ch.Title, Entities: []string{}, SearchTags: []string{ch.Title}, Body: companion.EpisodeBody{
				Chain:     []companion.ChainLink{{ID: "chain", Cause: "潮水涨了", Action: "邮差提着信往前走", Consequence: "找到了收信人", SourceRefs: refs}},
				Scenes:    []companion.Scene{{ID: "scene", Action: "把信封压在手心", Expression: "抿了抿嘴", Reading: "有点犹豫", SourceRefs: refs}},
				Contrasts: []companion.Fact{{ID: "contrast", Text: "嘴上不说，手却很诚实", SourceRefs: refs}}, Clues: []companion.Clue{},
				Topics: []companion.Topic{
					{Question: ch.Title + "里是谁先抿了嘴？", ItemIDs: []string{"scene"}},
					{Question: ch.Title + "里那封信去哪了？", ItemIDs: []string{"chain"}},
					{Question: ch.Title + "里谁嘴硬手软？", ItemIDs: []string{"contrast"}},
				},
			}}
		}
		raw, err := json.Marshal(data)
		if err != nil {
			return err
		}
		return emit(string(raw))
	})
	builder := &packBuilder{model: model, schemas: schemas, modelName: "isolated-model", cacheDir: t.TempDir(), resume: true, concurrency: 2}
	var out packOutput
	if err = builder.build(ctx, db, material, &out); err == nil || !strings.Contains(err.Error(), "2 repairs") {
		t.Fatalf("expected failed batch: %v", err)
	}
	var active int64
	if err = db.QueryRow(ctx, q.ActiveSet, w.Version).Scan(&active); err == nil {
		t.Fatalf("partially built batch activated as %d", active)
	}
	before := calls.Load()
	failing.Store(false)
	if err = builder.build(ctx, db, material, &out); err != nil {
		t.Fatal(err)
	}
	if out.Episodes != len(material.Members) || out.Topics != (len(material.Members)+1)*3 || calls.Load()-before != 3 || !repaired.Load() {
		t.Fatalf("resume didn't reuse accepted packs: %+v, new calls=%d", out, calls.Load()-before)
	}
	if err = companionCommand(ctx, []string{"plan", "--work", w.Slug}); err != nil {
		t.Fatal(err)
	}
	if err = companionCommand(ctx, []string{"verify", "--work", w.Slug}); err != nil {
		t.Fatal(err)
	}
	before = calls.Load()
	if err = builder.build(ctx, db, material, &packOutput{}); err != nil || calls.Load() != before {
		t.Fatalf("unchanged active set dispatched: %v", err)
	}
}

type sourceTestTransport func(*http.Request) (*http.Response, error)

func (f sourceTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCompanionMaterialTracesOnlyConfirmedSameMediumPredecessors(t *testing.T) {
	material := packMaterial{Work: packWork{Slug: "third-season", Version: 7, Origin: "external"}, Sources: map[string]companion.Source{},
		Predecessors: map[string]bool{}, Links: []sourceLink{{Provider: "bangumi", Edition: "30", URL: "https://bgm.tv/subject/30"}}}
	material.add(companion.Source{Edition: "candidate:season-one", URL: "https://bgm.tv/subject/10", Text: "前作关系：她先把东西藏起来，他帮她挡住了来人。"})
	source := publicPackSources{client: &http.Client{Transport: sourceTestTransport(func(r *http.Request) (*http.Response, error) {
		values := map[string]string{
			"/v0/subjects/30":            `{"name":"第三季","summary":"本季接续前作。","date":"2026-01-01","type":2}`,
			"/v0/subjects/30/characters": `[{"name":"猫猫","actors":[{"name":"示例声优"}]}]`,
			"/v0/subjects/30/subjects":   `[{"id":20,"type":2,"relation":"前传","name":"第二季"},{"id":40,"type":2,"relation":"续集"},{"id":90,"type":1,"relation":"前传"}]`,
			"/v0/subjects/20":            `{"name":"第二季","summary":"两个人开始合作。","date":"2025-01-01","type":2}`,
			"/v0/subjects/20/subjects":   `[{"id":10,"type":2,"relation":"前传","name":"第一季"}]`,
			"/v0/subjects/10":            `{"name":"第一季","summary":"两人在药房相识。","date":"2024-01-01","type":2}`,
			"/v0/subjects/10/subjects":   `[]`,
			"/v0/episodes":               `{"data":[{"name":"一封信","desc":"他先注意到她藏起来的信封。"}]}`,
		}
		body, ok := values[r.URL.Path]
		if !ok {
			return nil, fmt.Errorf("unexpected source %s", r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	if err := source.enrich(context.Background(), &material); err != nil {
		t.Fatal(err)
	}
	if len(material.Predecessors) != 2 || !material.Predecessors["bangumi:10"] || !material.Predecessors["bangumi:20"] {
		t.Fatalf("predecessors=%v", material.Predecessors)
	}
	found := false
	for _, s := range material.Sources {
		if s.Edition == "bangumi:10" && strings.Contains(s.Text, "前作关系") {
			found = true
		}
		if s.Digest == "" || strings.HasPrefix(s.Edition, "candidate:") {
			t.Fatalf("source not resolved: %+v", s)
		}
	}
	if !found {
		t.Fatal("published prior-season relationship was not retained")
	}
}

func TestCompanionRejectsUnanswerableAndCopiedTopics(t *testing.T) {
	sources := map[string]companion.Source{"s1": {Edition: "fixture@1", Chapter: "first", Text: "他捏着车票，轻声说“坐稳了”。"}}
	newValidator := func() packValidator {
		return packValidator{sources: sources, editions: map[string]bool{"fixture@1": true}, items: map[string]bool{}, chapter: "first"}
	}
	episode := func() companion.Episode {
		return companion.Episode{SearchTags: []string{"车票", "渡船"}, Body: companion.EpisodeBody{
			Chain:  []companion.ChainLink{{ID: "link", Cause: "起风", Action: "提醒乘客", Consequence: "乘客坐稳", SourceRefs: []string{"s1"}}},
			Scenes: []companion.Scene{{ID: "scene", Action: "捏紧车票", Quote: "坐稳了", SourceRefs: []string{"s1"}}},
			Topics: []companion.Topic{{Question: "捏车票那下紧张吗？", ItemIDs: []string{"scene"}},
				{Question: "他为什么提醒乘客？", ItemIDs: []string{"link"}}, {Question: "船上第 1 集的车票有什么用？", ItemIDs: []string{"scene"}}},
		}}
	}
	for _, tc := range []struct {
		name     string
		mutate   func(*companion.Episode)
		previous map[string]bool
	}{
		{"unknown item", func(e *companion.Episode) { e.Body.Topics[0].ItemIDs = []string{"missing"} }, nil},
		{"dangling source", func(e *companion.Episode) { e.Body.Chain[0].SourceRefs = []string{"missing"} }, nil},
		{"invented quote", func(e *companion.Episode) { e.Body.Scenes[0].Quote = "下一站" }, nil},
		{"duplicate term", func(e *companion.Episode) { e.SearchTags = []string{"车票", " 车票 "} }, nil},
		{"copy rule", func(e *companion.Episode) { e.Body.Topics[0].Question = "您怎么看？" }, nil},
		{"episode-number template", func(*companion.Episode) {}, map[string]bool{topicKey("船上第 2 集的车票有什么用？"): true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := episode()
			tc.mutate(&e)
			if err := newValidator().validateEpisode(e, tc.previous); err == nil {
				t.Fatal("invalid package accepted")
			}
		})
	}
	if err := newValidator().validateEpisode(episode(), nil); err != nil {
		t.Fatal(err)
	}
}

func TestOptionalSceneAnchorsUseOnlyPublishedScenes(t *testing.T) {
	validator := packValidator{
		chapter: "letter", editions: map[string]bool{"story@1": true},
		sources: map[string]companion.Source{
			"passage": {Chapter: "letter", Edition: "story@1", Block: "shelf"},
			"scene":   {Chapter: "letter", Edition: "story@1", Scene: "mailbox"},
			"other":   {Chapter: "sequel", Edition: "story@1", Block: "desk"},
		},
	}
	episode := companion.Episode{Body: companion.EpisodeBody{Scenes: []companion.Scene{
		{SceneRef: "passage", SourceRefs: []string{"passage"}},
		{SceneRef: "scene"},
		{SceneRef: "other"},
		{SceneRef: "unknown"},
	}}}
	if !validator.dropPassageSceneRefs(&episode) {
		t.Fatal("expected a same-chapter passage to stay valid without a scene anchor")
	}
	for i, ref := range []string{"", "scene", "other", "unknown"} {
		if got := episode.Body.Scenes[i].SceneRef; got != ref {
			t.Fatalf("scene %d: got anchor %q, want %q", i, got, ref)
		}
	}
	if got := episode.Body.Scenes[0].SourceRefs; !slices.Equal(got, []string{"passage"}) {
		t.Fatalf("lost source passage: %v", got)
	}
}

func TestReviewedTopicCanBeDroppedOnlyWithThreeSurvivors(t *testing.T) {
	draft := json.RawMessage(`{"body":{"chain":[{"cause":"留下了一封信"}],"topics":["first","repeat","third","fourth"]}}`)
	want := `{"body":{"chain":[{"cause":"留下了一封信"}],"topics":["first","third","fourth"]}}`
	if got := discardRejectedTopics("episode", draft, []int{1}); string(got) != want {
		t.Fatalf("discarded topic: got %s", got)
	}
	for _, rejected := range [][]int{{1, 2}, {1, 1}, {5}, {-1}} {
		if got := discardRejectedTopics("episode", draft, rejected); got != nil {
			t.Fatalf("accepted invalid subset %v: %s", rejected, got)
		}
	}
}

func TestCompanionBaseSamplesAndTopicPunctuation(t *testing.T) {
	sources := map[string]companion.Source{
		"one":     {Chapter: "first", Block: "entry", Text: strings.Repeat("猫", 900)},
		"two":     {Chapter: "second", Block: "reply", Text: "她低声应了一句。"},
		"catalog": {Text: "版本资料"},
	}
	picked := basePackSources([]companion.Member{{Chapter: "first"}, {Chapter: "second"}}, sources)
	if len(picked) != 3 || len([]rune(picked["one"].Text)) > 440 || picked["two"].Text == "" || len([]rune(sources["one"].Text)) != 900 {
		t.Fatalf("incorrect passage sampling: %+v", picked)
	}
	validator := packValidator{items: map[string]bool{"a": true}}
	for _, question := range []string{"来聊聊这个 OP！", "这一幕的 ED 怎么接上情绪的？", "这对 CP 怎么突然有默契了？"} {
		if err := validator.topics([]companion.Topic{{Question: question, ItemIDs: []string{"a"}}}, nil); err != nil {
			t.Fatalf("%s: %v", question, err)
		}
	}
}
