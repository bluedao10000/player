package router

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"anime-agent/api/internal/handler/reader"
	"anime-agent/api/internal/testsupport"
	"go.uber.org/zap"
)

const explorationHealthPath = "/internal/health/exploration"

func TestExplorationHealthRequiresInternalToken(t *testing.T) {
	token := strings.Repeat("x", 32)
	t.Setenv("FOLIO_EXPLORATION_TOKEN", token)
	api := New(nil, zap.NewNop())
	for _, auth := range []string{"", "Bearer wrong", token} {
		req := httptest.NewRequest(http.MethodGet, explorationHealthPath, nil)
		req.Header.Set("Authorization", auth)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		if res.Code != http.StatusForbidden || res.Body.Len() != 0 {
			t.Fatalf("unexpected unauthenticated response: %d %s", res.Code, res.Body)
		}
	}
	shortToken := strings.Repeat("x", 31)
	t.Setenv("FOLIO_EXPLORATION_TOKEN", shortToken)
	req := httptest.NewRequest(http.MethodGet, explorationHealthPath, nil)
	req.Header.Set("Authorization", "Bearer "+shortToken)
	res := httptest.NewRecorder()
	api.ServeHTTP(res, req)
	if res.Code != http.StatusForbidden || res.Body.Len() != 0 {
		t.Fatalf("short token accepted: %d %s", res.Code, res.Body)
	}
}

func TestExplorationHealthDegradesWithoutDatabase(t *testing.T) {
	token := strings.Repeat("x", 32)
	t.Setenv("FOLIO_EXPLORATION_TOKEN", token)
	t.Setenv("FOLIO_EXPLORATION_GO_PERCENT", "0")
	api := New(nil, zap.NewNop())
	req := httptest.NewRequest(http.MethodGet, explorationHealthPath, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	res := httptest.NewRecorder()
	api.ServeHTTP(res, req)
	var summary struct{ Status string }
	if err := json.Unmarshal(res.Body.Bytes(), &summary); err != nil || res.Code != http.StatusServiceUnavailable ||
		summary.Status != "degraded" || res.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("health without database: %d %s / %v", res.Code, res.Body, err)
	}
}

func TestExplorationHealthReportsRolloutAndDatabaseFailure(t *testing.T) {
	db := testsupport.Database(t)
	token := strings.Repeat("x", 32)
	t.Setenv("FOLIO_EXPLORATION_TOKEN", token)
	t.Setenv("FOLIO_EXPLORATION_SLOTS", "7")
	runtime := reader.NewExplorationRuntime(db, reader.ExplorationSlots(), nil)
	api := New(db, zap.NewNop(), runtime)
	check := func(percent string, wantCode int, want string) {
		t.Helper()
		t.Setenv("FOLIO_EXPLORATION_GO_PERCENT", percent)
		req := httptest.NewRequest(http.MethodGet, explorationHealthPath, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		var summary struct {
			GoPercent, Slots, Active, RunningGoTurns, ExpiredGoTurns, RunningLegacyTurns int
			ExecutorConfigured                                                           bool
			Status                                                                       string
		}
		if err := json.Unmarshal(res.Body.Bytes(), &summary); err != nil || res.Code != wantCode || summary.Status != want ||
			summary.Slots != 7 || summary.Active != 0 || summary.ExecutorConfigured || summary.RunningGoTurns != 0 ||
			summary.ExpiredGoTurns != 0 || summary.RunningLegacyTurns != 0 || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("health = %d %s / %v", res.Code, res.Body, err)
		}
		if expected := map[string]int{"0": 0, "42": 42}[percent]; summary.GoPercent != expected {
			t.Fatalf("goPercent = %d, want %d", summary.GoPercent, expected)
		}
	}
	check("0", 200, "ok")
	check("42", 503, "degraded")
	db.Close()
	check("0", 503, "degraded")
}
