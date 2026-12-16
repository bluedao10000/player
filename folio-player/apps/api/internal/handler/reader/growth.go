package reader

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	queries "anime-agent/api/internal/repository/queries/reader"
	account "anime-agent/api/internal/service/reader"
	"github.com/gin-gonic/gin"
)

type visitEvent struct {
	Pack      string    `json:"utm_content,omitempty"`
	ID        string    `json:"event_id"`
	Anonymous string    `json:"anonymous_id"`
	Session   string    `json:"session_id"`
	Name      string    `json:"event_name"`
	Page      string    `json:"page_type"`
	Work      string    `json:"work_id"`
	Content   string    `json:"content_id"`
	Medium    string    `json:"medium"`
	Source    string    `json:"source"`
	Campaign  string    `json:"campaign"`
	Device    string    `json:"device_type"`
	Internal  bool      `json:"internal"`
	Automated bool      `json:"automated"`
	Milestone int       `json:"milestone"`
	Consent   time.Time `json:"consent_since"`
}

var uuid4 = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
var publicSlug = regexp.MustCompile("^[a-z0-9]+(-[a-z0-9]+)*$")
var crawler = regexp.MustCompile("(?i)bot|spider|crawler|slurp|bingpreview|facebookexternalhit")
var automation = regexp.MustCompile("(?i)headless|playwright|puppeteer|codex|lighthouse|selenium|curl/|python-requests")
var sources = []string{"baidu", "bing", "google", "bilibili", "xiaohongshu", "zhihu", "douyin", "weibo", "tieba", "nga", "douban", "wechat", "qq", "kuaishou", "x", "reddit", "folio", "referral", "direct"}

func traffic(e visitEvent, ua string) string {
	switch {
	case e.Internal:
		return "internal"
	case e.Automated || automation.MatchString(ua):
		return "agent"
	case crawler.MatchString(ua):
		return "crawler"
	default:
		return "reader"
	}
}
func (e visitEvent) valid() bool {
	if !uuid4.MatchString(e.ID) || !uuid4.MatchString(e.Anonymous) || !uuid4.MatchString(e.Session) || e.Consent.IsZero() || e.Consent.After(time.Now().Add(time.Minute)) {
		return false
	}
	if !slices.Contains(sources, e.Source) || !slices.Contains([]string{"organic", "social", "referral", "direct", "paid", "cpc", "email", "share", "other"}, e.Medium) || !slices.Contains([]string{"", "first-readers", "kusuriya-ep12", "xhs-profile", "roleplay-card", "answer-card"}, e.Campaign) || !slices.Contains([]string{"mobile", "desktop", "tablet"}, e.Device) {
		return false
	}
	detail := slices.Contains([]string{"work", "character", "chapter", "scene"}, e.Page)
	if detail {
		for _, v := range []string{e.Work, e.Content} {
			if len(v) > 128 || !publicSlug.MatchString(v) {
				return false
			}
		}
	} else if !slices.Contains([]string{"home", "works", "characters", "stories", "me", "shelf", "login", "knowledge", "play"}, e.Page) || e.Work != "" || e.Content != "" {
		return false
	}
	if e.Name == "edition_prompt" {
		return e.Page == "chapter" && e.Milestone >= 1 && e.Milestone <= 3
	}
	if e.Name == "reading_progress" {
		return e.Page == "chapter" && slices.Contains([]int{25, 50, 75}, e.Milestone)
	}
	if e.Milestone != 0 {
		return false
	}
	switch e.Name {
	case "hero_impression", "hero_chat_click":
		return e.Page == "chapter"
	case "chat_reply", "share_landing", "share_first_turn", "share_card_preview", "share_card_save", "share_card_share", "guest_trial_exhausted", "community_click":
		return true
	case "page_view", "return_visit":
		return true
	case "work_view", "character_view", "chapter_view", "scene_view":
		return detail && e.Name == e.Page+"_view"
	case "edition_seen_a", "edition_seen_b", "edition_open_a", "edition_open_b", "edition_turn1", "edition_turn2", "reading_start", "reading_time", "chapter_complete", "bookmark_add", "scene_return":
		return e.Page == "chapter"
	}
	return false
}
func (s service) analytics(c *gin.Context) {
	env := os.Getenv("FOLIO_ANALYTICS_ENV")
	if !slices.Contains([]string{"development", "test", "production"}, env) {
		c.Status(204)
		return
	}
	var e visitEvent
	d := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 2048))
	d.DisallowUnknownFields()
	if d.Decode(&e) != nil || !errors.Is(d.Decode(&struct{}{}), io.EOF) || !e.valid() {
		c.Status(400)
		return
	}
	var digest []byte
	if token, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer "); ok && len(token) == 64 {
		v := sha256.Sum256([]byte(token))
		digest = v[:]
	}
	kind := traffic(e, c.Request.UserAgent())
	rows, err := s.db.Query(c.Request.Context(), queries.RecordEvent, digest, e.ID, e.Anonymous, e.Session, e.Name, e.Page, e.Work, e.Content, e.Source, e.Medium, e.Campaign, e.Device, env, kind, e.Milestone, e.Consent)
	if err != nil {
		unavailable(c)
		return
	}
	defer rows.Close()
	fresh := false
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			unavailable(c)
			return
		}
		fresh = fresh || name == e.Name
	}
	if rows.Err() != nil {
		unavailable(c)
		return
	}
	if e.Name == "page_view" && kind == "reader" && !account.Global(c.Request.Context()) && packUUID.MatchString(e.Pack) {
		if _, err := s.db.Exec(c.Request.Context(), queries.PackVisit, e.Pack, tokenDigest(e.Pack+"/"+e.Anonymous)); err != nil {
			unavailable(c)
			return
		}
	}
	if fresh && kind == "reader" && env == "production" {
		c.JSON(201, gin.H{"event_name": e.Name, "page_type": e.Page, "source": e.Source})
		return
	}
	c.Status(204)
}
