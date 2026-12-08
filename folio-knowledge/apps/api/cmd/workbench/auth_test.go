package main

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestWorkbenchSession(t *testing.T) {
	hash, err := bcrypt.GenerateFromPassword([]byte("test-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	auth := newWorkbenchAuth("operator", hash)
	peer := netip.MustParseAddr("192.0.2.8")
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	var cookie *http.Cookie
	call := func(method, path, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		auth.serve(res, req, peer, next)
		if res.Code != want {
			t.Fatalf("%s %s: got %d, want %d", method, path, res.Code, want)
		}
		return res
	}

	if res := call("GET", "/", "", 303); res.Header().Get("Location") != "/login" {
		t.Fatal("anonymous browser should reach login")
	}
	if res := call("GET", "/api/v1/briefing", "", 401); res.Header().Get("WWW-Authenticate") != "" {
		t.Fatal("anonymous API should not trigger a browser authentication prompt")
	}
	call("GET", "/login", "", 200)
	call("POST", "/login", "username=operator&password=bad", 401)
	res := call("POST", "/login", "username=operator&password=test-password", 303)
	cookies := res.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("got %d cookies after login", len(cookies))
	}
	cookie = cookies[0]
	if cookie.Name != sessionCookie || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode ||
		cookie.Path != "/" || cookie.Domain != "" || cookie.MaxAge != int(sessionTTL.Seconds()) {
		t.Fatal("session cookie is missing required attributes")
	}
	call("GET", "/api/v1/briefing", "", 204)
	call("GET", "/logout", "", 405)
	call("POST", "/logout", "", 303)
	call("GET", "/api/v1/briefing", "", 401) // A previously issued cookie cannot restore the revoked session.
	cookie = nil
	for range loginLimit {
		call("POST", "/login", "username=operator&password=bad", 401)
	}
	if res := call("POST", "/login", "username=operator&password=test-password", 429); res.Header().Get("Retry-After") == "" {
		t.Fatal("rate-limited login should report when to retry")
	}
}
