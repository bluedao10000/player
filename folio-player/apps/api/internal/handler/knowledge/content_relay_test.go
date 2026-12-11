package knowledge

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestRelayPublishedWorkWithoutReaderCredentials(t *testing.T) {
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if r.URL.Path != "/api/v1/knowledge/worlds" || r.URL.RawQuery != "placement=home" ||
			r.Header.Get("If-None-Match") != `"old"` || r.Header.Get("Cookie") != "" ||
			r.Header.Get("Authorization") != "" || r.Header.Get("X-Global-Relay-Secret") != "" || len(body) != 0 || err != nil {
			t.Errorf("unexpected content request: %s", r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"items":[{"slug":"tidepost"}]}`)
	}))
	t.Cleanup(site.Close)
	t.Setenv("CONTENT_API_URL", site.URL)
	router := gin.New()
	Routes(router, nil)
	req := httptest.NewRequest("GET", "/api/v1/knowledge/worlds?placement=home", strings.NewReader("private"))
	req.Header.Set("Cookie", "session=private")
	req.Header.Set("Authorization", "Bearer private")
	req.Header.Set("X-Global-Relay-Secret", "private")
	req.Header.Set("If-None-Match", `"old"`)
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 || res.Body.String() != `{"items":[{"slug":"tidepost"}]}` {
		t.Fatalf("status=%d body=%s", res.Code, res.Body.String())
	}
}

func TestRelayWeeklyUpdatesWithoutReaderCredentials(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/api/v1/knowledge/weekly-updates?region=cn" ||
			r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected request for weekly updates: %s", r.URL)
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			_, _ = io.WriteString(w, `{"items":[]}`)
		}
	}))
	t.Cleanup(upstream.Close)
	t.Setenv("CONTENT_API_URL", upstream.URL)
	router := gin.New()
	Routes(router, nil)
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		req := httptest.NewRequest(method, "/api/v1/knowledge/weekly-updates?region=cn", nil)
		req.Header.Set("Cookie", "session=private")
		req.Header.Set("Authorization", "Bearer private")
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != http.StatusOK || (method == http.MethodHead && res.Body.Len() != 0) {
			t.Fatalf("%s: status=%d body=%s", method, res.Code, res.Body.String())
		}
	}
}
