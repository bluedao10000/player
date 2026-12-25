package content

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"time"

	"folio.local/apps/api/content/internal/repository/database"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const prefix = "/api/v1/knowledge/"

const (
	pageQuery = `SELECT body FROM knowledge_content_pages WHERE work=$1 AND page=$2`
	homeQuery = `SELECT jsonb_build_object('items',coalesce(jsonb_agg(home ORDER BY home_position,work),'[]'))
FROM knowledge_content_publications WHERE home IS NOT NULL`
	discoveryQuery = `SELECT jsonb_build_object('items',coalesce(jsonb_agg(discovery ORDER BY home_position,work),'[]'))
FROM knowledge_content_publications WHERE discovery IS NOT NULL`
	sitemapQuery = `SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('href',href,'lastmod',lastmod) ORDER BY href),'[]'))
FROM (
	SELECT entry->>'href' AS href,max((entry->>'lastmod')::timestamptz) AS lastmod
	FROM knowledge_content_publications p CROSS JOIN LATERAL jsonb_array_elements(p.sitemap->'items') entry
	GROUP BY entry->>'href'
) x`
)

// Handler exposes published projections only. It has no reader, payment, or editor routes.
func Handler(db *pgxpool.Pool, roleplayToken string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		_, err := db.Exec(ctx, `SELECT 1 FROM knowledge_content_publications, knowledge_content_pages LIMIT 0`)
		if err != nil {
			http.Error(w, "content unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	register := func(path, query, kind string) {
		mux.HandleFunc("GET "+prefix+path, func(w http.ResponseWriter, r *http.Request) {
			if path == "worlds" {
				if placement := r.URL.Query(); placement.Has("placement") && placement.Get("placement") != "home" {
					http.Error(w, "unknown placement", http.StatusBadRequest)
					return
				}
			}
			var args []any
			if kind != "" {
				if slug := r.PathValue("slug"); slug != "" {
					args = []any{r.PathValue("work"), kind + "/" + slug}
				} else {
					args = []any{r.PathValue("work"), kind}
				}
			}
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			writeContentJSON(ctx, w, r, db, "no-cache", query, args...)
		})
	}
	register("discovery", discoveryQuery, "")
	register("sitemap-entries", sitemapQuery, "")
	mux.HandleFunc("GET "+prefix+"weekly-updates", weeklyUpdates(db, time.Now))
	mux.HandleFunc("GET "+prefix+"latest-updates", latestUpdates(db, time.Now))
	register("worlds", homeQuery, "")
	register("worlds/{work}", pageQuery, "world")
	register("worlds/{work}/characters/{slug}", pageQuery, "character")
	register("worlds/{work}/chapters/{slug}", pageQuery, "chapter")
	register("worlds/{work}/scenes/{slug}", pageQuery, "scene")
	if roleplayToken != "" {
		mux.HandleFunc("POST "+prefix+"roleplay/activity-metadata", withRoleplayToken(roleplayToken, roleplayActivityMetadata(db)))
		mux.HandleFunc("GET "+prefix+"worlds/{work}/episodes/{slug}/roleplay", withRoleplayToken(roleplayToken, func(w http.ResponseWriter, r *http.Request) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			work, chapter := r.PathValue("work"), r.PathValue("slug")
			query := r.URL.Query()
			region, progress := query.Get("region"), query.Get("readerProgress") == "1"
			if region == "cn" {
				writeContentJSON(ctx, w, r, db, "no-store", regionalRoleplayQuery, work, chapter, region, progress, heardBindings)
				return
			}
			if region != "" || progress {
				http.NotFound(w, r)
				return
			}
			writeContentJSON(ctx, w, r, db, "no-store", pageQuery, work, "roleplay/"+chapter)
		}))
	}
	return mux
}

func withRoleplayToken(token string, handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
			http.NotFound(w, r)
			return
		}
		handler(w, r)
	}
}

func writeContentJSON(ctx context.Context, w http.ResponseWriter, r *http.Request, db *pgxpool.Pool, cache, query string, args ...any) {
	body, err := database.ReadJSON(ctx, db, query, args...)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
	case err != nil:
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "content unavailable", http.StatusServiceUnavailable)
	default:
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", cache)
		if r.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
	}
}
