package main

import (
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/base64"
	"html/template"
	"io"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	sessionCookie = "__Host-folio-workbench"
	sessionTTL    = 12 * time.Hour
	loginWindow   = time.Minute
	loginLimit    = 8
)

var (
	//go:embed login.html
	loginHTML string
	//go:embed login.js
	loginJS       string
	loginTemplate = template.Must(template.New("login").Parse(loginHTML))
)

type loginAttempts struct {
	reset time.Time
	count int
}

type workbenchAuth struct {
	operator string
	hash     []byte
	mu       sync.Mutex
	sessions map[string]time.Time
	attempts map[netip.Addr]loginAttempts
}

func newWorkbenchAuth(operator string, hash []byte) *workbenchAuth {
	return &workbenchAuth{operator: operator, hash: hash, sessions: make(map[string]time.Time), attempts: make(map[netip.Addr]loginAttempts)}
}

func (a *workbenchAuth) sessionValid(r *http.Request) bool {
	cookie, err := r.Cookie(sessionCookie)
	if err != nil {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return time.Now().Before(a.sessions[cookie.Value])
}

func (a *workbenchAuth) loginAllowed(peer netip.Addr) (time.Duration, bool) {
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	attempts := a.attempts[peer]
	if !now.Before(attempts.reset) {
		attempts = loginAttempts{reset: now.Add(loginWindow)}
	}
	if attempts.count >= loginLimit {
		return attempts.reset.Sub(now), false
	}
	attempts.count++
	a.attempts[peer] = attempts
	return 0, true
}

func writeSessionCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: value, Path: "/", Secure: true, HttpOnly: true,
		SameSite: http.SameSiteStrictMode, MaxAge: maxAge,
	})
}

func (a *workbenchAuth) beginSession(w http.ResponseWriter) bool {
	var random [32]byte
	if _, err := rand.Read(random[:]); err != nil {
		return false
	}
	id := base64.RawURLEncoding.EncodeToString(random[:])
	now := time.Now()
	a.mu.Lock()
	for token, expires := range a.sessions {
		if !now.Before(expires) {
			delete(a.sessions, token)
		}
	}
	if len(a.sessions) >= 128 {
		a.mu.Unlock()
		return false
	}
	a.sessions[id] = now.Add(sessionTTL)
	a.mu.Unlock()
	writeSessionCookie(w, id, int(sessionTTL.Seconds()))
	return true
}

func renderLogin(w http.ResponseWriter, status int, user, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_ = loginTemplate.Execute(w, struct{ User, Message string }{user, message})
}

func (a *workbenchAuth) login(w http.ResponseWriter, r *http.Request, peer netip.Addr) {
	if a.sessionValid(r) {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	if r.Method != http.MethodPost {
		renderLogin(w, http.StatusOK, a.operator, "")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := r.ParseForm(); err != nil {
		renderLogin(w, http.StatusBadRequest, a.operator, "登录请求无效，请重新填写。")
		return
	}
	user, password := r.PostForm.Get("username"), r.PostForm.Get("password")
	wait, allowed := a.loginAllowed(peer)
	if !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		renderLogin(w, http.StatusTooManyRequests, user, "尝试次数过多，请稍等片刻再登录。")
		return
	}

	matches := bcrypt.CompareHashAndPassword(a.hash, []byte(password)) == nil
	if subtle.ConstantTimeCompare([]byte(user), []byte(a.operator)) != 1 || !matches {
		renderLogin(w, http.StatusUnauthorized, user, "用户名或密码不正确，请重试。")
		return
	}
	if !a.beginSession(w) {
		renderLogin(w, http.StatusServiceUnavailable, user, "暂时无法建立登录会话，请稍后重试。")
		return
	}
	a.mu.Lock()
	delete(a.attempts, peer)
	a.mu.Unlock()
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (a *workbenchAuth) serve(w http.ResponseWriter, r *http.Request, peer netip.Addr, next http.Handler) {
	switch r.URL.Path {
	case "/login":
		a.login(w, r, peer)
	case "/login.js":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = io.WriteString(w, loginJS)
	case "/logout":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if cookie, err := r.Cookie(sessionCookie); err == nil {
			a.mu.Lock()
			delete(a.sessions, cookie.Value)
			a.mu.Unlock()
		}
		writeSessionCookie(w, "", -1)
		http.Redirect(w, r, "/login", http.StatusSeeOther)
	default:
		if a.sessionValid(r) {
			r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
			next.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"code":"session_required","message":"请重新登录工作台。"}}`)
			return
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		http.Error(w, "Authentication required", http.StatusUnauthorized)
	}
}
