package knowledge

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"anime-agent/api/internal/config"
	"github.com/gin-gonic/gin"
)

const latestLimit = 12

var (
	latestSlug  = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	latestCover = regexp.MustCompile(`^(/art/([a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+\.(webp|jpe?g|png)|/i/([a-f0-9]{64}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}))$`)
	latestHTTP  = http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
)

type latestUpdate struct {
	Work        string    `json:"work"`
	Chapter     string    `json:"chapter"`
	WorkName    string    `json:"workName"`
	Episode     int       `json:"episode"`
	Href        string    `json:"href"`
	AiredAt     time.Time `json:"airedAt"`
	Status      string    `json:"status"`
	AvailableAt time.Time `json:"availableAt"`
	Revision    int64     `json:"revision"`
	Image       string    `json:"image,omitempty"`
}

type latestFeed struct {
	Items []latestUpdate `json:"items"`
}

func latestUpdatesRelay() gin.HandlerFunc {
	origin := config.WeeklyContentOrigin()
	enabled := config.WeeklyEnabled() && config.RoleplayEnabled() && origin != nil &&
		config.RoleplayContentOrigin() != nil && strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN")) != ""
	works, episodes := config.WeeklyPilotWorks(), config.RoleplayPilotEpisodes()
	var upstream string
	if enabled {
		target := origin.JoinPath("api", "v1", "knowledge", "latest-updates")
		target.RawQuery = url.Values{
			"region": {"cn"}, "pilotWork": slices.Sorted(maps.Keys(works)), "pilotEpisode": slices.Sorted(maps.Keys(episodes)),
		}.Encode()
		upstream = target.String()
	}
	return func(c *gin.Context) {
		if c.Query("region") != "cn" {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusBadRequest, gin.H{"error": "请选择国内地区。"})
			return
		}
		unavailable := func() {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "最新可聊暂时无法加载。"})
		}
		if !enabled {
			unavailable()
			return
		}
		ctx, cancel := readContext(c)
		defer cancel()
		// GET also handles HEAD so its validator corresponds to the exact same items.
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, upstream, nil)
		if err != nil {
			unavailable()
			return
		}
		request.Header.Set("Accept", "application/json")
		request.Header.Set("Cache-Control", "no-cache")
		response, err := latestHTTP.Do(request)
		if err != nil {
			unavailable()
			return
		}
		defer response.Body.Close()
		const maxBody = 64 << 10
		var feed latestFeed
		body, err := io.ReadAll(io.LimitReader(response.Body, maxBody+1))
		if response.StatusCode != http.StatusOK || err != nil || len(body) > maxBody ||
			json.Unmarshal(body, &feed) != nil || feed.Items == nil {
			unavailable()
			return
		}
		body, err = json.Marshal(visibleLatestUpdates(feed, works, episodes))
		if err != nil {
			unavailable()
			return
		}
		c.Header("Content-Type", "application/json; charset=utf-8")
		// A fresh snapshot is consulted for every request, including conditional reads,
		// so withdrawal and publication take effect as soon as their transaction commits.
		c.Header("Cache-Control", "public, no-cache, must-revalidate")
		c.Header("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(body)))
		http.ServeContent(c.Writer, c.Request, "", time.Time{}, bytes.NewReader(body))
	}
}

func visibleLatestUpdates(feed latestFeed, works, episodes map[string]bool) latestFeed {
	visible := make([]latestUpdate, 0, latestLimit)
	seen := make(map[string]bool)
	for _, item := range feed.Items {
		if seen[item.Work] || !latestSlug.MatchString(item.Work) || !latestSlug.MatchString(item.Chapter) ||
			len(works) != 0 && !works[item.Work] || len(episodes) != 0 && !episodes[item.Work+"/"+item.Chapter] ||
			item.Status != "aired" || item.Episode < 1 || item.Revision < 1 || strings.TrimSpace(item.WorkName) == "" ||
			item.AiredAt.IsZero() || item.AvailableAt.Before(item.AiredAt) {
			continue
		}
		if item.Href != "/work/"+item.Work+"/chapter/"+item.Chapter && (item.Work != "tidepost" || item.Href != "/story/"+item.Chapter) {
			continue
		}
		if !latestCover.MatchString(item.Image) {
			item.Image = ""
		}
		seen[item.Work] = true
		visible = append(visible, item)
		if len(visible) == latestLimit {
			break
		}
	}
	return latestFeed{Items: visible}
}
