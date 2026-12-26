package knowledge

import (
	"errors"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"folio.local/apps/api/content"
	reads "folio.local/apps/api/internal/repository/catalog"
)

func worldRoutes(g *gin.RouterGroup, db *pgxpool.Pool, verify CatalogVerifier) {
	g.Match([]string{http.MethodGet, http.MethodHead}, "/weekly-updates", weeklyUpdatesRelay())
	g.Match([]string{http.MethodGet, http.MethodHead}, "/latest-updates", latestUpdatesRelay(db, verify))
	// These are the only public content routes. The reader's roleplay and
	// activity endpoints retain their own authentication and projection.
	g = g.Group("", func(c *gin.Context) {
		if reader := content.ForRoute(c.Request.Context(), content.Worlds); reader != nil {
			c.Abort()
			reader.Public().ServeHTTP(c.Writer, c.Request)
		}
	})
	if origin := os.Getenv("CONTENT_API_URL"); origin != "" {
		g = g.Group("", publicContentRelay(origin))
	}
	g.GET("/sitemap-entries", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.SitemapEntries(ctx, db)
		writeJSON(c, body, err)
	})
	g.GET("/discovery", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.Discovery(ctx, db)
		if err == nil {
			body = withEditions(mergeOps(body, opsRead(ctx, "discovery"), ""), "", false)
		}
		writeJSON(c, body, err)
	})
	g.GET("/worlds", func(c *gin.Context) {
		if c.DefaultQuery("placement", "home") != "home" {
			c.JSON(400, gin.H{"error": "unknown placement"})
			return
		}
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.HomeWorlds(ctx, db)
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		// Active companion topics can change without a release revision.
		c.Header("Cache-Control", "no-cache")
		body, err := reads.World(ctx, db, c.Param("work"))
		if w := c.Param("work"); err == nil && latestSlug.MatchString(w) {
			body = withEditions(mergeOps(body, opsRead(ctx, "worlds/"+w), w), w, false)
		}
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/characters/:person", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		c.Header("Cache-Control", "no-cache")
		work, person := c.Param("work"), c.Param("person")
		body, err := reads.Character(ctx, db, work, person)
		if err == nil {
			body = attachCharacterTopics(ctx, db, work, person, body)
		}
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/chapters/:chapter", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		// Active companion topics can change without a release revision.
		c.Header("Cache-Control", "no-cache")
		body, err := reads.Chapter(ctx, db, c.Param("work"), c.Param("chapter"))
		w, ch := c.Param("work"), c.Param("chapter")
		if errors.Is(err, pgx.ErrNoRows) && latestSlug.MatchString(w) && latestSlug.MatchString(ch) && strings.HasPrefix(ch, "episode-") {
			if extra := opsRead(ctx, "worlds/"+w+"/chapters/"+ch); len(extra) > 0 {
				body, err = extra, nil
			}
		}
		if err == nil {
			body = withEditions(body, w, true)
		}
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/scenes/:scene", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		// Active companion topics can change without a release revision.
		c.Header("Cache-Control", "no-cache")
		body, err := reads.Scene(ctx, db, c.Param("work"), c.Param("scene"))
		writeJSON(c, body, err)
	})
}

func publicContentRelay(origin string) gin.HandlerFunc {
	target, err := url.Parse(origin)
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Hostname() == "" ||
		target.User != nil || target.ForceQuery || target.RawQuery != "" || target.Fragment != "" ||
		(target.Path != "" && target.Path != "/") {
		return func(c *gin.Context) {
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "invalid content origin"})
		}
	}
	target.Path = ""
	relay := &httputil.ReverseProxy{Rewrite: func(request *httputil.ProxyRequest) {
		request.SetURL(target)
		request.Out.Body = nil
		request.Out.ContentLength = 0
		request.Out.TransferEncoding = nil
		request.Out.Header = make(http.Header)
		for _, name := range []string{"Accept", "If-Modified-Since", "If-None-Match"} {
			for _, value := range request.In.Header.Values(name) {
				request.Out.Header.Add(name, value)
			}
		}
	}}
	return func(c *gin.Context) {
		c.Abort()
		ctx, cancel := readContext(c)
		defer cancel()
		relay.ServeHTTP(c.Writer, c.Request.WithContext(ctx))
	}
}
