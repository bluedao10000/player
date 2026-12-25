package knowledge_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"

	routing "folio.local/apps/api/global/internal/router"
	"folio.local/apps/api/global/internal/testsupport"
	sqltest "folio.local/apps/api/global/internal/testsupport/fixtures"
)

func TestReaderConsentSessionAndParagraphs(t *testing.T) {
	db := testsupport.Database(t)
	r := gin.New()
	routing.Register(r, db)
	ctx := context.Background()
	seedCode := func(age string, attempts int) {
		t.Helper()
		hash, err := bcrypt.GenerateFromPassword([]byte("123456"), bcrypt.MinCost)
		if err != nil {
			t.Fatal(err)
		}
		_, err = db.Exec(ctx, sqltest.SeedEmailCode, hash, age, attempts)
		if err != nil {
			t.Fatal(err)
		}
	}
	var token, id string
	call := func(method, path string, body any, status int) map[string]any {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "/api/v1/reader/"+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Reader-ID", id)
		res := httptest.NewRecorder()
		r.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s got %d, want %d", path, res.Code, status)
		}
		var out map[string]any
		if res.Code == 200 {
			if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
		}
		return out
	}
	verify := gin.H{"email": "Test@Example.org", "code": "123456"}
	seedCode("6 min", 0)
	call("POST", "verify", verify, 400)
	seedCode("0 sec", 4)
	call("POST", "verify", gin.H{"email": "test@example.org", "code": "000000"}, 400)
	call("POST", "verify", verify, 400)
	seedCode("0 sec", 0)
	token = call("POST", "verify", verify, 200)["token"].(string)
	call("POST", "verify", verify, 400)
	state := call("GET", "state", nil, 200)
	if state["pending"] != true {
		t.Fatal("expected pending import")
	}
	id = state["id"].(string)
	item := gin.H{"href": "/story/last-ferry", "title": "末班渡船", "work": "潮汐邮局", "anchor": "reading-3", "percent": 80, "recordedAt": 100}
	importText := gin.H{"title": "Last Ferry", "titleLang": "en", "work": "Tidepost", "workLang": "en", "excerpt": "The ferry sailed.", "excerptLang": "en"}
	item["localized"] = importText
	imported := gin.H{"choice": "merge", "bookmarks": []any{item, item}, "positions": []any{item}}
	call("POST", "merge", imported, 204)
	merged := call("GET", "state", nil, 200)
	mergedPosition := merged["positions"].([]any)[0].(map[string]any)
	for key, value := range importText {
		if mergedPosition[key] != value {
			t.Fatalf("guest import did not preserve %s: %v", key, mergedPosition)
		}
	}
	item["anchor"] = "reading-2"
	item["percent"] = 30
	item["recordedAt"] = 200
	item["excerpt"] = "渡船靠岸。"
	item["localized"] = gin.H{"title": "Last Ferry", "titleLang": "en", "work": "潮汐邮局", "workLang": "zh-CN", "excerpt": "渡船靠岸。"}
	call("POST", "progress", item, 400)
	item["localized"].(gin.H)["excerptLang"] = "zh-CN"
	call("POST", "progress", item, 204)
	item["anchor"] = "reading-1"
	item["recordedAt"] = 90
	delete(item, "localized")
	item["titleLang"] = "ja"
	item["excerptLang"] = "en"
	call("POST", "progress", item, 204)
	item["href"] = "/story/night-courier"
	call("POST", "merge", imported, 204)
	state = call("GET", "state", nil, 200)
	saved := state["bookmarks"].([]any)
	positions := state["positions"].([]any)
	if state["pending"] != false || len(saved) != 1 || len(positions) != 1 || positions[0].(map[string]any)["anchor"] != "reading-2" {
		t.Fatal("import/retry did not preserve latest paragraph")
	}
	// A second device signs in after the guest import and the later progress update.
	firstToken := token
	seedCode("0 sec", 0)
	token = call("POST", "verify", verify, 200)["token"].(string)
	second := call("GET", "state", nil, 200)
	secondSaved := second["bookmarks"].([]any)
	secondPositions := second["positions"].([]any)
	if token == firstToken || second["id"] != id || len(secondSaved) != 1 || len(secondPositions) != 1 ||
		secondSaved[0].(map[string]any)["href"] != "/story/last-ferry" ||
		secondPositions[0].(map[string]any)["anchor"] != "reading-2" {
		t.Fatal("second session did not restore the saved chapter and latest paragraph")
	}
	replayed := secondPositions[0].(map[string]any)
	if replayed["title"] != "Last Ferry" || replayed["titleLang"] != "en" ||
		replayed["excerpt"] != "渡船靠岸。" || replayed["excerptLang"] != "zh-CN" || replayed["workLang"] != "zh-CN" {
		t.Fatalf("second session did not restore saved field provenance: %v", replayed)
	}
	call("POST", "logout", gin.H{}, 204)
	call("GET", "state", nil, 401)
	token = firstToken
	call("GET", "state", nil, 200)

	id = "stale"
	call("POST", "progress", item, 409)
	id = state["id"].(string)
	call("POST", "logout", gin.H{}, 204)
	call("GET", "state", nil, 401)
}
