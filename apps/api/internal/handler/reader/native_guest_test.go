package reader

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// Apple and WeChat converge here after provider verification.
func TestNativeLoginClaimsGuestChat(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	g := trialClient{api: a}.issue(t)
	const path = "exploration/tidepost"
	var opened exploreTestSnapshot
	if err := json.Unmarshal(g.call(t, "GET", path, nil, 200), &opened); err != nil || opened.SessionID == "" {
		t.Fatal("missing guest session", err)
	}
	res := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(res)
	c.Request = httptest.NewRequest("POST", "/api/v1/reader/native/wechat", nil)
	c.Request.Header.Set("X-Guest-Token", g.token)
	service{db: a.db}.finishNative(c, func(pgx.Tx, string) (string, error) { return a.reader, nil })
	var grant struct{ Token string }
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &grant) != nil || grant.Token == "" {
		t.Fatalf("native login failed: %d", res.Code)
	}
	a.token = grant.Token
	g.call(t, "GET", path, nil, 401)
	claimed := exploreTestResponse(t, a.readerRequest("GET", path+"?session="+opened.SessionID, nil), 200)
	if claimed.SessionID != opened.SessionID {
		t.Fatal("native login lost guest chat")
	}
}
