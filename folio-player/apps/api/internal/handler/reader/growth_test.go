package reader

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	queries "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/testsupport"
	fixtures "anime-agent/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func eventID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func TestAnalyticsTraffic(t *testing.T) {
	for _, v := range []struct {
		ua                  string
		internal, webdriver bool
		want                string
	}{
		{"Mozilla/5.0", false, false, "reader"},
		{"Baiduspider/2.0", false, false, "crawler"},
		{"Googlebot", false, false, "crawler"},
		{"Mozilla/5.0", true, false, "internal"},
		{"Mozilla/5.0", false, true, "agent"},
		{"HeadlessChrome", false, false, "agent"},
	} {
		if got := traffic(visitEvent{Internal: v.internal, Automated: v.webdriver}, v.ua); got != v.want {
			t.Errorf("%+v got %s", v, got)
		}
	}
}
func TestAnalyticsIngestion(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	r := gin.New()
	Routes(r, db)
	t.Setenv("FOLIO_ANALYTICS_ENV", "production")
	e := visitEvent{ID: eventID(), Anonymous: eventID(), Session: eventID(), Name: "reading_progress", Page: "chapter", Work: "tidepost", Content: "night-courier", Device: "mobile", Source: "direct", Medium: "direct", Milestone: 25, Consent: time.Now().Add(-time.Minute)}
	submit := func(data any, ua, token string) int {
		b, _ := json.Marshal(data)
		req := httptest.NewRequest("POST", "/api/v1/reader/analytics", bytes.NewReader(b))
		req.Header.Set("User-Agent", ua)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	check := func(got, want int) {
		t.Helper()
		if got != want {
			t.Fatalf("got %d want %d", got, want)
		}
	}
	check(submit(e, "Mozilla", ""), 201)
	check(submit(e, "Mozilla", ""), 204)
	e.ID = eventID()
	check(submit(e, "Mozilla", ""), 204)
	e.Milestone = 50
	e.Internal = true
	check(submit(e, "Mozilla", ""), 204)
	e.ID = eventID()
	e.Internal = false
	e.Milestone = 75
	check(submit(e, "Baiduspider", ""), 204)
	var token string
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var id string
		if err := tx.QueryRow(ctx, queries.FindOrCreateReader, "test@example.invalid").Scan(&id); err != nil {
			return err
		}
		var err error
		token, err = newSession(ctx, tx, id)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	e.Name = "page_view"
	e.Milestone = 0
	e.ID = eventID()
	check(submit(e, "Mozilla", token), 201)
	check(submit(e, "Mozilla", token), 204)
	var total, eligible, actors, signups, logins int
	if err := db.QueryRow(ctx, fixtures.GrowthCounts).Scan(&total, &eligible, &actors, &signups, &logins); err != nil {
		t.Fatal(err)
	}
	if total != 6 || eligible != 4 || actors != 1 || signups != 1 || logins != 1 {
		t.Fatalf("counts %d %d %d %d %d", total, eligible, actors, signups, logins)
	}
	var payload map[string]any
	b, _ := json.Marshal(e)
	json.Unmarshal(b, &payload)
	payload["email"] = "private@example.invalid"
	check(submit(payload, "Mozilla", ""), 400)
	for _, name := range []string{"signup_complete", "membership_purchase", "login_complete"} {
		e.Name = name
		check(submit(e, "Mozilla", ""), 400)
	}
}

func TestAnalyticsPurchases(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, fixtures.SeedGrowthPurchases); err != nil {
		t.Fatal(err)
	}
	var n int
	var amount float64
	if err := db.QueryRow(ctx, fixtures.GrowthPurchaseTotals).Scan(&n, &amount); err != nil {
		t.Fatal(err)
	}
	if n != 2 || amount != 22.2 {
		t.Fatalf("count %d total %v", n, amount)
	}
}

func TestAcquisitionContract(t *testing.T) {
	e := visitEvent{ID: eventID(), Anonymous: eventID(), Session: eventID(), Consent: time.Now(), Device: "mobile", Name: "chapter_view", Page: "chapter", Work: "example", Content: "pilot", Medium: "social", Campaign: "kusuriya-ep12"}
	for _, src := range []string{"tieba", "nga", "douyin", "xiaohongshu", "wechat", "reddit", "qq", "x", "weibo", "douban", "kuaishou", "folio"} {
		e.Source = src
		if !e.valid() {
			t.Fatal(src)
		}
	}
	e.Medium = "share"
	e.Campaign = "roleplay-card"
	if !e.valid() {
		t.Fatal("share")
	}
	for _, bad := range []string{eventID(), "12345678901", "hello there", "unknown-name", "a@example.com"} {
		e.Campaign = bad
		if e.valid() {
			t.Fatal("unregistered campaign")
		}
	}
	e.Campaign = "answer-card"
	for _, name := range []string{"hero_impression", "hero_chat_click", "share_landing", "chat_reply", "share_first_turn", "guest_trial_exhausted", "community_click", "share_card_share", "share_card_save", "share_card_preview"} {
		e.Name = name
		if !e.valid() {
			t.Fatal(name)
		}
	}
}
