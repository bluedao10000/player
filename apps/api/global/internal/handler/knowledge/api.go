package knowledge

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	catalog "folio.local/apps/api/global/internal/model/knowledge"
	reads "folio.local/apps/api/global/internal/repository/catalog"
	q "folio.local/apps/api/global/internal/repository/queries/catalog"
	shared "folio.local/apps/api/internal/handler/knowledge"
)

func limit(c *gin.Context) int {
	n, e := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if e != nil || n < 1 || n > 100 {
		c.JSON(400, gin.H{"error": "limit must be 1..100"})
		return 0
	}
	return n
}
func readContext(c *gin.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(c.Request.Context(), 10*time.Second)
}
func writeJSON(c *gin.Context, result []byte, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		c.JSON(404, gin.H{"error": "work not found"})
		return
	}
	if err != nil {
		log.Printf("knowledge query: %v", err)
		c.JSON(503, gin.H{"error": "knowledge database unavailable"})
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", result)
}
func Routes(r *gin.Engine, db *pgxpool.Pool) {
	r.GET("/i/:digest", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		var mime string
		var body []byte
		err := db.QueryRow(ctx, q.PublishedFeedAsset, c.Param("digest")).Scan(&mime, &body)
		if err != nil {
			writeJSON(c, nil, err)
			return
		}
		c.Header("Cache-Control", "no-cache")
		c.Data(http.StatusOK, mime, body)
	})
	g := r.Group("/api/v1/knowledge")
	worldRoutes(g, db)
	g.Match([]string{http.MethodGet, http.MethodHead}, "/weekly-updates", shared.WeeklyUpdatesRelay("global"))
	g.GET("/works", func(c *gin.Context) {
		n := limit(c)
		if n == 0 {
			return
		}
		q := strings.TrimSpace(c.Query("q"))
		after := c.Query("after")
		if len(q) > 512 || (after != "" && !catalog.ValidUUID(after)) {
			c.JSON(400, gin.H{"error": "invalid q or after"})
			return
		}
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.Works(ctx, db, q, after, n)
		writeJSON(c, body, err)
	})
	g.GET("/works/:id", func(c *gin.Context) {
		id := c.Param("id")
		if !catalog.ValidUUID(id) {
			c.JSON(400, gin.H{"error": "invalid work UUID"})
			return
		}
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.Work(ctx, db, id)
		writeJSON(c, body, err)
	})
	g.GET("/sources", func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.Sources(ctx, db)
		writeJSON(c, body, err)
	})
	g.GET("/match-candidates", func(c *gin.Context) {
		n := limit(c)
		if n == 0 {
			return
		}
		ctx, cancel := readContext(c)
		defer cancel()
		body, err := reads.MatchCandidates(ctx, db, n)
		writeJSON(c, body, err)
	})
}
