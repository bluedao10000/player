package content

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"time"

	"folio.local/apps/api/content/internal/repository/database"
	"folio.local/apps/api/content/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5/pgxpool"
)

func latestUpdates(db *pgxpool.Pool, clock func() time.Time) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if query.Get("region") != "cn" {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "region must be cn", http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		body, err := readLatest(ctx, db, clock(), query["pilotWork"], query["pilotEpisode"])
		if err != nil {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "content unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "public, no-cache, must-revalidate")
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(body)))
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
	}
}

func readLatest(ctx context.Context, db *pgxpool.Pool, now time.Time, works, episodes []string) ([]byte, error) {
	// A nil slice encodes SQL NULL. Empty arrays mean all published works.
	if works == nil {
		works = []string{}
	}
	if episodes == nil {
		episodes = []string{}
	}
	return database.ReadJSON(ctx, db, catalog.LatestUpdates, now, works, episodes)
}
