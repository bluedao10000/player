package knowledge

import (
	"context"
	"errors"
	q "folio.local/apps/api/global/internal/repository/queries/catalog"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	reads "folio.local/apps/api/global/internal/repository/catalog"
)

// A withdrawal or a changed source page automatically invalidates its translation.
func translatedPage(ctx context.Context, c *gin.Context, db *pgxpool.Pool, key string) bool {
	if c.Query("locale") != "en" {
		return false
	}
	var body []byte
	err := db.QueryRow(ctx, q.CurrentTranslatedPage, c.Param("work"), key, "en").Scan(&body)
	if errors.Is(err, pgx.ErrNoRows) {
		return false
	}
	c.Header("Cache-Control", "no-cache")
	writeJSON(c, body, err)
	return true
}

func worldRoutes(g *gin.RouterGroup, db *pgxpool.Pool) {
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
		if translatedPage(ctx, c, db, "world") {
			return
		}
		body, err := reads.World(ctx, db, c.Param("work"))
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/characters/:person", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		if translatedPage(ctx, c, db, "character/"+c.Param("person")) {
			return
		}
		body, err := reads.Character(ctx, db, c.Param("work"), c.Param("person"))
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/chapters/:chapter", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		// Active companion topics can change without a release revision.
		c.Header("Cache-Control", "no-cache")
		if translatedPage(ctx, c, db, "chapter/"+c.Param("chapter")) {
			return
		}
		body, err := reads.Chapter(ctx, db, c.Param("work"), c.Param("chapter"))
		writeJSON(c, body, err)
	})
	g.GET("/worlds/:work/scenes/:scene", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		// Active companion topics can change without a release revision.
		c.Header("Cache-Control", "no-cache")
		if translatedPage(ctx, c, db, "scene/"+c.Param("scene")) {
			return
		}
		body, err := reads.Scene(ctx, db, c.Param("work"), c.Param("scene"))
		writeJSON(c, body, err)
	})
}
