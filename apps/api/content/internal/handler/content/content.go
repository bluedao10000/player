package content

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"time"

	"folio.local/apps/api/content/internal/repository/database"
	"folio.local/apps/api/content/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const prefix = "/api/v1/knowledge/"

// Handler exposes published projections only. It has no reader, payment, or editor routes.
func Handler(db *pgxpool.Pool, roleplayToken string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		_, err := db.Exec(ctx, catalog.CheckPublishedContent)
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
			if kind == "world" && r.URL.Query().Get("region") == "global" {
				writeContentJSON(ctx, w, r, db, "no-cache", catalog.PublishedGlobalWorld, r.PathValue("work"))
				return
			}
			if kind == "character" {
				writeTransformedContentJSON(ctx, w, r, db, "no-cache", func(body []byte) []byte {
					return attachCharacterTopics(ctx, db, r.PathValue("work"), r.PathValue("slug"), body)
				}, query, args...)
				return
			}
			writeContentJSON(ctx, w, r, db, "no-cache", query, args...)
		})
	}
	register("discovery", catalog.PublishedDiscovery, "")
	register("sitemap-entries", catalog.PublishedSitemap, "")
	mux.HandleFunc("GET "+prefix+"weekly-updates", weeklyUpdates(db, time.Now))
	mux.HandleFunc("GET "+prefix+"latest-updates", latestUpdates(db, time.Now))
	register("worlds", catalog.PublishedHome, "")
	register("worlds/{work}", catalog.PublishedPage, "world")
	register("worlds/{work}/characters/{slug}", catalog.PublishedPage, "character")
	register("worlds/{work}/chapters/{slug}", catalog.PublishedPage, "chapter")
	register("worlds/{work}/scenes/{slug}", catalog.PublishedPage, "scene")
	if roleplayToken != "" {
		mux.HandleFunc("POST "+prefix+"roleplay/activity-metadata", withRoleplayToken(roleplayToken, roleplayActivityMetadata(db)))
		mux.HandleFunc("GET "+prefix+"worlds/{work}/episodes/{slug}/roleplay", withRoleplayToken(roleplayToken, func(w http.ResponseWriter, r *http.Request) {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			work, chapter := r.PathValue("work"), r.PathValue("slug")
			query := r.URL.Query()
			region, progress := query.Get("region"), query.Get("readerProgress") == "1"
			if (region == "cn" || region == "global") && len(query["region"]) == 1 {
				writeTransformedContentJSON(ctx, w, r, db, "no-store", func(body []byte) []byte {
					return attachRoleplaySceneOpeners(ctx, db, region, progress, body)
				}, catalog.RegionalRoleplay, work, chapter, region, progress, heardBindings)
				return
			}
			if query.Has("region") || progress {
				http.NotFound(w, r)
				return
			}
			writeContentJSON(ctx, w, r, db, "no-store", catalog.PublishedPage, work, "roleplay/"+chapter)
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
	writeTransformedContentJSON(ctx, w, r, db, cache, nil, query, args...)
}

func writeTransformedContentJSON(ctx context.Context, w http.ResponseWriter, r *http.Request, db *pgxpool.Pool, cache string, transform func([]byte) []byte, query string, args ...any) {
	body, err := database.ReadJSON(ctx, db, query, args...)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
	case err != nil:
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "content unavailable", http.StatusServiceUnavailable)
	default:
		if transform != nil {
			body = transform(body)
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", cache)
		if r.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
	}
}
