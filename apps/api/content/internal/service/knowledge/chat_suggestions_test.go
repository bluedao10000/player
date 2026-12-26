package knowledge_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"folio.local/apps/agent/suggestions"
	contenthandler "folio.local/apps/api/content/internal/handler/content"
	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/testsupport"
	sqltest "folio.local/apps/api/content/internal/testsupport/fixtures"
)

func TestChatSuggestionsPlanBuildResumeModerateAndContentProjection(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, sqltest.SeedSuggestionContentMatrix); err != nil {
		t.Fatal(err)
	}

	var beforeRev int64
	if err := db.QueryRow(ctx, sqltest.ReadContentPublicationRevision, "apotheca-herb").Scan(&beforeRev); err != nil {
		t.Fatal(err)
	}

	// 1. Plan reports exact coverage stats and missing-material reasons without calling any model.
	plan, err := knowledge.PlanChatSuggestions(ctx, db, "", "cn", "zh-CN")
	if err != nil {
		t.Fatal(err)
	}
	if plan.CharactersTotal != 6 || plan.CharactersReady != 5 || plan.CharactersMissing != 1 ||
		plan.CharacterMissingReasons["missing_character_profile"] != 1 {
		t.Fatalf("unexpected character plan: %+v", plan)
	}
	if plan.ScenesTotal != 5 || plan.ScenesReady != 4 || plan.ScenesMissing != 1 ||
		plan.SceneMissingReasons["missing_scene_opening"] != 1 {
		t.Fatalf("unexpected scene plan: %+v", plan)
	}
	if plan.EstimatedModelCalls != 9 || plan.EstimatedCostUSD <= 0 {
		t.Fatalf("unexpected estimate: %+v", plan)
	}

	// 2. Dry-run build makes 0 model calls and writes nothing.
	drySummary, err := knowledge.BuildChatSuggestions(ctx, db, nil, knowledge.ChatSuggestionBuildOptions{
		DryRun: true, Market: "cn", Locale: "zh-CN",
	})
	if err != nil || !drySummary.DryRun || drySummary.ModelCalls != 0 || drySummary.Generated != 0 {
		t.Fatalf("unexpected dry-run summary: %+v err=%v", drySummary, err)
	}

	// 3. Real build with deterministic model generates all ready items and saves checkpoint.
	var modelCalls atomic.Int32
	model := suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		modelCalls.Add(1)
		// Ensure private scene goal & hesitation never reach the suggestion model!
		if strings.Contains(prompt, "隐藏目标绝不能泄露") || strings.Contains(prompt, "私密顾虑绝不能泄露") {
			t.Errorf("private scene notes leaked into backfill prompt: %s", prompt)
		}
		var req struct {
			Task      suggestions.TaskKind   `json:"task"`
			Character string                 `json:"character"`
			Materials []suggestions.Material `json:"materials"`
		}
		if err := json.Unmarshal([]byte(prompt), &req); err != nil {
			t.Fatal(err)
		}
		var ids []string
		for _, m := range req.Materials {
			ids = append(ids, m.ID)
		}
		refsJSON, _ := json.Marshal(ids)
		refs := string(refsJSON)
		switch {
		case req.Task == suggestions.TaskCharacterTopics && strings.Contains(prompt, "渡口账房"):
			return `[{"text":"渡口账房连一文船票差价都记这么清？","refIds":` + refs + `}]`, nil
		case req.Task == suggestions.TaskCharacterTopics && strings.Contains(prompt, "药铺门房"):
			return `[{"text":"门房嘴上说没等人，却掀了三次帘？","refIds":` + refs + `}]`, nil
		case req.Task == suggestions.TaskCharacterTopics:
			return `[{"text":"` + req.Character + `这个反差细节也太好嗑了吧！","refIds":` + refs + `},{"text":"` + req.Character + `下次还会这么嘴硬吗？","refIds":` + refs + `}]`, nil
		case strings.Contains(prompt, "指尖却还沾着药粉"):
			return `[{"text":"袖子是干净了。手呢？","refIds":` + refs + `},{"text":"这味药这么难洗？","refIds":` + refs + `}]`, nil
		case strings.Contains(prompt, "我还没敢拆"):
			return `[{"text":"我坐这儿。你慢慢看。","refIds":` + refs + `}]`, nil
		default:
			return `[{"text":"扇子都收了，还要我猜？","refIds":` + refs + `}]`, nil
		}
	})

	cp := filepath.Join(t.TempDir(), "checkpoint.json")
	summary, err := knowledge.BuildChatSuggestions(ctx, db, model, knowledge.ChatSuggestionBuildOptions{
		Market: "cn", Locale: "zh-CN", Concurrency: 2, CheckpointPath: cp, ModelName: "fixture-model",
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Generated != 9 || summary.SkippedMissing != 2 || summary.Failed != 0 || modelCalls.Load() != 9 {
		t.Fatalf("unexpected build summary: %+v calls=%d", summary, modelCalls.Load())
	}

	// Verify backfill NEVER bumped content publication revision!
	var afterRev int64
	if err := db.QueryRow(ctx, sqltest.ReadContentPublicationRevision, "apotheca-herb").Scan(&afterRev); err != nil || afterRev != beforeRev {
		t.Fatalf("backfill mutated publication revision: %d -> %d (err=%v)", beforeRev, afterRev, err)
	}

	// 4. Re-running build is 100% idempotent (0 extra model calls!).
	rerun, err := knowledge.BuildChatSuggestions(ctx, db, model, knowledge.ChatSuggestionBuildOptions{
		Market: "cn", Locale: "zh-CN", Concurrency: 2, CheckpointPath: cp,
	})
	if err != nil || rerun.ModelCalls != 0 || rerun.SkippedCached != 9 {
		t.Fatalf("idempotent rerun made extra work: %+v err=%v", rerun, err)
	}

	// 5. Content HTTP handler projects characterTopics (same-name cross-work isolated!) & CN readerStarters, while global stays clean!
	handler := contenthandler.Handler(db, "test-token")
	get := func(path, auth string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", path, nil)
		if auth != "" {
			req.Header.Set("Authorization", "Bearer "+auth)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}

	aqing1 := get("/api/v1/knowledge/worlds/apotheca-herb/characters/aqing", "")
	aqing2 := get("/api/v1/knowledge/worlds/lantern-ferry/characters/aqing", "")
	if aqing1.Code != 200 || !strings.Contains(aqing1.Body.String(), "门房嘴上说没等人") ||
		aqing2.Code != 200 || !strings.Contains(aqing2.Body.String(), "渡口账房连一文船票差价都记这么清") {
		t.Fatalf("same-name cross-work topics failed: aqing1=%s aqing2=%s", aqing1.Body, aqing2.Body)
	}

	cnRP := get("/api/v1/knowledge/worlds/apotheca-herb/episodes/ep-1/roleplay?region=cn", "test-token")
	if cnRP.Code != 200 || !strings.Contains(cnRP.Body.String(), "袖子是干净了。手呢？") {
		t.Fatalf("CN roleplay projection missing readerStarters: %d %s", cnRP.Code, cnRP.Body)
	}
	globalRP := get("/api/v1/knowledge/worlds/apotheca-herb/episodes/ep-1/roleplay?region=global", "test-token")
	if globalRP.Code != 200 || strings.Contains(globalRP.Body.String(), "readerStarters") {
		t.Fatalf("global roleplay must stay compatible without CN readerStarters: %d %s", globalRP.Code, globalRP.Body)
	}

	// 6. Ops moderation: pin ahead of generated + disable hides immediately!
	rows, err := knowledge.ModerateChatSuggestions(ctx, db, knowledge.ChatSuggestionModeration{
		Kind: suggestions.TaskCharacterTopics, Work: "apotheca-herb", Target: "qingdai",
		Pinned: []string{"运营置顶：青黛的药箱里到底装了多少种草药？"}, SetPin: true,
	})
	if err != nil || rows != 1 {
		t.Fatalf("pin moderation failed: rows=%d err=%v", rows, err)
	}
	pinnedChar := get("/api/v1/knowledge/worlds/apotheca-herb/characters/qingdai", "")
	if !strings.Contains(pinnedChar.Body.String(), "运营置顶：青黛的药箱里到底装了多少种草药？") {
		t.Fatalf("pinned topic not projected: %s", pinnedChar.Body)
	}

	disabled := true
	if _, err := knowledge.ModerateChatSuggestions(ctx, db, knowledge.ChatSuggestionModeration{
		Kind: suggestions.TaskCharacterTopics, Work: "apotheca-herb", Target: "qingdai", Disabled: &disabled,
	}); err != nil {
		t.Fatal(err)
	}
	disabledChar := get("/api/v1/knowledge/worlds/apotheca-herb/characters/qingdai", "")
	if strings.Contains(disabledChar.Body.String(), "characterTopics") {
		t.Fatalf("disabled target still projected characterTopics: %s", disabledChar.Body)
	}
}
