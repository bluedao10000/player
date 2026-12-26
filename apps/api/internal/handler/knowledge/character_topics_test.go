package knowledge

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"folio.local/apps/agent/suggestions"
	"folio.local/apps/api/internal/repository/queries/catalog"
	"folio.local/apps/api/internal/testsupport"
	"folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
)

func TestCharacterTopicsDualProjectionDigestInvalidationAndKillSwitch(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()

	// Seed a brand-new subscribed work + character in site_knowledge_heads.
	pageV1 := map[string]any{
		"work":           map[string]any{"slug": "new-work-sugg", "title": "新番测试"},
		"character":      map[string]any{"slug": "brand-new-rin", "name": "凛音", "role": "修钟表的夜班学徒"},
		"intro":          "总把停摆的怀表贴在耳边听三秒再决定修不修。",
		"appearances":    []any{},
		"scene_previews": []any{},
	}
	rawCharV1, _ := json.Marshal(pageV1)
	pagesV1, _ := json.Marshal(map[string]any{"character/brand-new-rin": pageV1})
	if _, err := db.Exec(ctx, fixtures.SeedSubscribedCharacterHead, "new-work-sugg", 1, "dig-v1", pagesV1); err != nil {
		t.Fatal(err)
	}

	inV1, ok := suggestions.CharacterInputFromJSON(rawCharV1)
	if !ok {
		t.Fatal("failed to parse CharacterInputFromJSON")
	}
	topicsJSON, _ := json.Marshal([]string{"凛音为什么总把停摆的怀表贴耳听三秒？", "夜班修表最难修的是哪一只？"})
	if _, err := db.Exec(ctx, catalog.UpsertChatSuggestions,
		suggestions.DefaultMarket, suggestions.DefaultLocale, string(suggestions.TaskCharacterTopics),
		"new-work-sugg", "brand-new-rin", inV1.Digest(), suggestions.PolicyVersion,
		topicsJSON, "", "fixture", []byte("{}"),
	); err != nil {
		t.Fatal(err)
	}

	r := gin.New()
	worldRoutes(r.Group("/api/v1/knowledge"), db, nil)

	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		return w
	}

	// 1. Subscribed snapshot path serves characterTopics and no-cache.
	res := get("/api/v1/knowledge/worlds/new-work-sugg/characters/brand-new-rin")
	if res.Code != 200 || !strings.Contains(res.Body.String(), "凛音为什么总把停摆的怀表贴耳听三秒？") {
		t.Fatalf("expected characterTopics on subscribed snapshot path: %d %s", res.Code, res.Body)
	}
	if res.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("expected Cache-Control: no-cache, got %q", res.Header().Get("Cache-Control"))
	}

	// 2. Discovery never preloads characterTopics.
	disc := get("/api/v1/knowledge/discovery")
	if disc.Code != 200 || strings.Contains(disc.Body.String(), "characterTopics") {
		t.Fatalf("discovery must never preload characterTopics: %d %s", disc.Code, disc.Body)
	}

	// 3. Kill switch disables characterTopics immediately.
	t.Setenv("CHAT_OPENING_SUGGESTIONS_ENABLED", "false")
	off := get("/api/v1/knowledge/worlds/new-work-sugg/characters/brand-new-rin")
	if off.Code != 200 || strings.Contains(off.Body.String(), "characterTopics") {
		t.Fatalf("CHAT_OPENING_SUGGESTIONS_ENABLED=false must omit characterTopics: %s", off.Body)
	}
	t.Setenv("CHAT_OPENING_SUGGESTIONS_ENABLED", "true")

	// 4. Updating character profile intro changes content_digest -> stale cached topics immediately vanish!
	pageV2 := map[string]any{
		"work":           map[string]any{"slug": "new-work-sugg", "title": "新番测试"},
		"character":      map[string]any{"slug": "brand-new-rin", "name": "凛音", "role": "修钟表的夜班学徒"},
		"intro":          "换了新资料：现在负责修复教堂顶楼的旧摆钟。",
		"appearances":    []any{},
		"scene_previews": []any{},
	}
	pagesV2, _ := json.Marshal(map[string]any{"character/brand-new-rin": pageV2})
	if _, err := db.Exec(ctx, fixtures.SeedSubscribedCharacterHead, "new-work-sugg", 2, "dig-v2", pagesV2); err != nil {
		t.Fatal(err)
	}
	afterUpdate := get("/api/v1/knowledge/worlds/new-work-sugg/characters/brand-new-rin")
	if afterUpdate.Code != 200 || strings.Contains(afterUpdate.Body.String(), "characterTopics") {
		t.Fatalf("stale cached topics survived profile update: %s", afterUpdate.Body)
	}

	// 5. Legacy path (editor_raw_person) also attaches characterTopics when digest matches!
	legacyRes := get("/api/v1/knowledge/worlds/tidepost/characters/keeper")
	if legacyRes.Code == 200 {
		legacyIn, ok := suggestions.CharacterInputFromJSON(legacyRes.Body.Bytes())
		if !ok {
			t.Fatalf("failed to parse legacy character page: %s", legacyRes.Body)
		}
		legacyTopics, _ := json.Marshal([]string{"守站人为什么总盯着末班渡船？"})
		if _, err := db.Exec(ctx, catalog.UpsertChatSuggestions,
			suggestions.DefaultMarket, suggestions.DefaultLocale, string(suggestions.TaskCharacterTopics),
			"tidepost", "keeper", legacyIn.Digest(), suggestions.PolicyVersion,
			legacyTopics, "", "fixture", []byte("{}"),
		); err != nil {
			t.Fatal(err)
		}
		withLegacy := get("/api/v1/knowledge/worlds/tidepost/characters/keeper")
		if withLegacy.Code != 200 || !strings.Contains(withLegacy.Body.String(), "守站人为什么总盯着末班渡船？") {
			t.Fatalf("legacy character path did not attach characterTopics: %d %s", withLegacy.Code, withLegacy.Body)
		}
	}
}
