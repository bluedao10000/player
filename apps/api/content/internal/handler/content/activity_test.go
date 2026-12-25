package content

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"folio.local/apps/api/content/internal/testsupport"
	fixture "folio.local/apps/api/content/internal/testsupport/fixtures"
)

func TestRoleplayActivityMetadata(t *testing.T) {
	db := testsupport.Database(t)
	if _, err := db.Exec(context.Background(), fixture.SeedActivityMetadata); err != nil {
		t.Fatal(err)
	}
	const token = "test-only-metadata-credential"
	mux := Handler(db, token)
	request := func(authorization, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, prefix+"roleplay/activity-metadata", strings.NewReader(body))
		req.Header.Set("Authorization", authorization)
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, req)
		if out.Code != status || out.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("status %d, want %d: %s", out.Code, status, out.Body)
		}
		return out
	}
	const input = `{"region":"cn","episodes":[{"work":"sample","chapter":"episode-1"},{"work":"sample","chapter":"episode-1"},{"work":"sample","chapter":"episode-4"},{"work":"removed","chapter":"episode-1"}]}`
	auth := "Bearer " + token
	request("Bearer wrong", input, http.StatusNotFound)
	request(auth, `{"region":"cn","episodes":[{"work":"sample","chapter":"episode-1","predictionIndex":1}]}`, http.StatusBadRequest)
	request(auth, `{"region":"cn","episodes":[{"work":"../sample","chapter":"episode-1"}]}`, http.StatusBadRequest)
	request(auth, `{"region":"cn","episodes":[`+strings.Repeat(`{"work":"sample","chapter":"episode-1"},`, 60)+`{"work":"sample","chapter":"episode-1"}]}`, http.StatusBadRequest)
	check := func(region string, followups []any) {
		t.Helper()
		out := request(auth, strings.Replace(input, `"cn"`, `"`+region+`"`, 1), http.StatusOK)
		var response map[string]any
		if err := json.Unmarshal(out.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		expected := map[string]any{"items": []any{map[string]any{
			"work": "sample", "chapter": "episode-1", "revision": float64(5), "episode": float64(1),
			"scenes": []any{map[string]any{"id": "room", "characterName": "Character"}}, "followups": followups,
		}}}
		if !reflect.DeepEqual(response, expected) {
			t.Fatalf("%s metadata: %s", region, out.Body)
		}
	}
	check("cn", []any{
		map[string]any{"chapter": "episode-2", "episode": float64(2), "predictionIndex": float64(0)},
		map[string]any{"chapter": "episode-3", "episode": float64(3), "predictionIndex": float64(0)},
	})
	request(auth, strings.Replace(input, `"cn"`, `"global"`, 1), http.StatusBadRequest)
}
