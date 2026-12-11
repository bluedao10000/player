package knowledge

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	reads "anime-agent/api/internal/repository/catalog"
)

func worldRoutes(g *gin.RouterGroup, db *pgxpool.Pool) {
	if origin := os.Getenv("CONTENT_API_URL"); origin != "" {
		g = g.Group("", publicContentRelay(origin))
	}
	g.Match([]string{http.MethodGet, http.MethodHead}, "/weekly-updates", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "weekly updates unavailable"})
	})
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
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/characters/:person", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.Character(ctx, db, c.Param("work"), c.Param("person"))
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/chapters/:chapter", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		// Active companion topics can change without a release revision.
		c.Header("Cache-Control", "no-cache")
		body, err := reads.Chapter(ctx, db, c.Param("work"), c.Param("chapter"))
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
