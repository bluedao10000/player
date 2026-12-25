package knowledge

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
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

	"folio.local/apps/api/content"
	"folio.local/apps/api/internal/config"
	q "folio.local/apps/api/internal/repository/queries/catalog"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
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

type CatalogVerifier func(work, chapter, id string, raw []byte, at time.Time) (int, int64, error)

func latestUpdatesRelay(db *pgxpool.Pool, verify CatalogVerifier) gin.HandlerFunc {
	// An explicit published source is authoritative, including withdrawals and failures.
	local := verify != nil && os.Getenv("ROLEPLAY_CONTENT_API_URL") == "" && os.Getenv("CONTENT_API_URL") == "" && strings.TrimSpace(os.Getenv("ROLEPLAY_CATALOG_RELEASES")) != "" && config.WeeklyEnabled() && config.RoleplayEnabled()
	origin := config.WeeklyContentOrigin()
	playable := config.WeeklyEnabled() && config.RoleplayEnabled() && strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN")) != ""
	remoteRoleplay := config.RoleplayContentOrigin() != nil
	works, episodes := config.WeeklyPilotWorks(), config.RoleplayPilotEpisodes()
	workKeys, episodeKeys := slices.Sorted(maps.Keys(works)), slices.Sorted(maps.Keys(episodes))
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
		ctx, cancel := readContext(c)
		defer cancel()
		reader := content.ForRoute(ctx, content.Latest)
		embeddedRoleplay := content.ForRoute(ctx, content.Roleplay) != nil
		if reader == nil && !embeddedRoleplay && local {
			feed, err := catalogUpdates(ctx, time.Now(), works, episodes, verify, func(ctx context.Context, w, id string) ([]byte, error) {
				var raw []byte
				err := db.QueryRow(ctx, q.Scene, w, id).Scan(&raw)
				return raw, err
			})
			if err != nil {
				unavailable()
				return
			}
			if config.OpsChapterOrigin() != nil && strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN")) != "" {
				var extra latestFeed
				if json.Unmarshal(opsRead(ctx, "latest-updates?region=cn"), &extra) == nil {
					feed.Items = append(extra.Items, feed.Items...)
					slices.SortStableFunc(feed.Items, func(a, b latestUpdate) int { return b.AvailableAt.Compare(a.AvailableAt) })
				}
			}
			serveLatest(c, homeFeed(c, feed, works, episodes, func(pins []string) latestFeed {
				var extra latestFeed
				if config.OpsChapterOrigin() != nil && strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN")) != "" {
					query := url.Values{"region": {"cn"}, "pilotWork": pins}
					_ = json.Unmarshal(opsRead(ctx, "latest-updates?"+query.Encode()), &extra)
				}
				return extra
			}), works, episodes)
			return
		}
		if !playable || (reader == nil && (origin == nil || (!remoteRoleplay && !embeddedRoleplay))) {
			unavailable()
			return
		}
		load := func(keys []string) (latestFeed, bool) {
			if reader != nil {
				body, err := reader.Latest(ctx, keys, episodeKeys)
				if err != nil {
					return latestFeed{}, false
				}
				return decodeLatest(body)
			}
			target := origin.JoinPath("api", "v1", "knowledge", "latest-updates")
			target.RawQuery = url.Values{
				"region": {"cn"}, "pilotWork": keys, "pilotEpisode": episodeKeys,
			}.Encode()
			return fetchLatest(ctx, target.String())
		}
		feed, ok := load(workKeys)
		if !ok {
			unavailable()
			return
		}
		serveLatest(c, homeFeed(c, feed, works, episodes, func(pins []string) latestFeed {
			extra, _ := load(pins)
			return extra
		}), works, episodes)
	}
}

// A separate filtered read can recover candidates outside the upstream top 12.
// Preserve the natural feed and its validator for iOS and all non-home callers.
func homeFeed(c *gin.Context, feed latestFeed, works, episodes map[string]bool, lookup func([]string) latestFeed) latestFeed {
	if c.Query("home") != "1" {
		return feed
	}
	pins := config.HomeFeaturedWorks()
	if len(pins) == 0 {
		return feed
	}
	visible := visibleLatestUpdates(feed, works, episodes)
	byWork := map[string]latestUpdate{}
	for _, item := range visible.Items {
		byWork[item.Work] = item
	}
	var missing []string
	for _, work := range pins {
		if _, ok := byWork[work]; ok {
			break
		}
		if len(works) == 0 || works[work] {
			missing = append(missing, work)
		}
	}
	if len(missing) > 0 {
		for _, item := range visibleLatestUpdates(lookup(missing), works, episodes).Items {
			if slices.Contains(missing, item.Work) {
				byWork[item.Work] = item
			}
		}
	}
	for _, work := range pins {
		if item, ok := byWork[work]; ok {
			return latestFeed{Items: append([]latestUpdate{item}, visible.Items...)}
		}
	}
	return visible
}

func fetchLatest(ctx context.Context, upstream string) (latestFeed, bool) {
	// GET also handles HEAD so its validator corresponds to the exact same items.
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, upstream, nil)
	if err != nil {
		return latestFeed{}, false
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Cache-Control", "no-cache")
	response, err := latestHTTP.Do(request)
	if err != nil {
		return latestFeed{}, false
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, maxLatestBody+1))
	if response.StatusCode != http.StatusOK || err != nil {
		return latestFeed{}, false
	}
	return decodeLatest(body)
}

const maxLatestBody = 64 << 10

func decodeLatest(body []byte) (latestFeed, bool) {
	var feed latestFeed
	if len(body) > maxLatestBody || json.Unmarshal(body, &feed) != nil || feed.Items == nil {
		return latestFeed{}, false
	}
	return feed, true
}

func serveLatest(c *gin.Context, feed latestFeed, works, episodes map[string]bool) {
	type itemWithHook struct {
		latestUpdate
		Hook string `json:"hook,omitempty"`
	}
	visible := visibleLatestUpdates(feed, works, episodes).Items
	items := make([]itemWithHook, len(visible))
	book := editions()
	for i, item := range visible {
		var hook string
		if e, ok := book[item.Work+"/"+item.Chapter]; ok {
			item.Image = e.Image
			if item.Href == "/work/"+item.Work+"/chapter/"+item.Chapter {
				hook = e.question()
			}
		}
		items[i] = itemWithHook{latestUpdate: item, Hook: hook}
	}
	body, err := json.Marshal(struct {
		Items []itemWithHook `json:"items"`
	}{Items: items})
	if err != nil {
		c.AbortWithStatus(503)
		return
	}
	c.Header("Content-Type", "application/json; charset=utf-8")
	// A fresh snapshot is consulted for every request, including conditional reads,
	// so withdrawal and publication take effect as soon as their transaction commits.
	c.Header("Cache-Control", "public, no-cache, must-revalidate")
	c.Header("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(body)))
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, bytes.NewReader(body))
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
		if item.Href != "/work/"+item.Work+"/chapter/"+item.Chapter {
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

func catalogUpdates(ctx context.Context, now time.Time, works, episodes map[string]bool, verify CatalogVerifier, load func(context.Context, string, string) ([]byte, error)) (latestFeed, error) {
	var feed latestFeed
	seen := map[string]bool{}
	for _, entry := range strings.Fields(os.Getenv("ROLEPLAY_CATALOG_RELEASES")) {
		key, stamp, _ := strings.Cut(entry, "@")
		parts := strings.Split(key, "/")
		at, err := time.Parse(time.RFC3339, stamp)
		if len(parts) != 3 || err != nil || at.IsZero() || !latestSlug.MatchString(parts[0]) || !latestSlug.MatchString(parts[1]) || !latestSlug.MatchString(parts[2]) {
			continue
		}
		w, ch, id := parts[0], parts[1], parts[2]
		pair := w + "/" + ch
		if seen[pair] || len(works) > 0 && !works[w] || len(episodes) > 0 && !episodes[pair] {
			continue
		}
		seen[pair] = true
		if at.After(now) {
			continue
		}
		raw, err := load(ctx, w, id)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return feed, err
		}
		episode, revision, err := verify(w, ch, id, raw, at)
		if err != nil {
			continue
		}
		var page struct {
			Work struct {
				Title string
				Image string `json:"hero_asset_key"`
			}
		}
		if json.Unmarshal(raw, &page) != nil {
			continue
		}
		feed.Items = append(feed.Items, latestUpdate{Work: w, Chapter: ch, WorkName: page.Work.Title, Episode: episode, Revision: revision, Image: page.Work.Image, Href: "/work/" + w + "/chapter/" + ch, Status: "aired", AiredAt: at, AvailableAt: at})
	}
	slices.SortStableFunc(feed.Items, func(a, b latestUpdate) int { return b.AvailableAt.Compare(a.AvailableAt) })
	return feed, nil
}
