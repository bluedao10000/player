package content

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"anime-agent/api/internal/repository/queries/catalog"
	"folio.local/agent/roleplay"
	"github.com/jackc/pgx/v5/pgxpool"
)

type activityEpisode struct {
	Work    string `json:"work"`
	Chapter string `json:"chapter"`
}

func roleplayActivityMetadata(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Region   string            `json:"region"`
			Episodes []activityEpisode `json:"episodes"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF ||
			(input.Region != "cn" && input.Region != "global") || len(input.Episodes) < 1 || len(input.Episodes) > 60 {
			http.Error(w, "invalid episode metadata request", http.StatusBadRequest)
			return
		}
		for _, episode := range input.Episodes {
			if !roleplay.ValidSlug(episode.Work) || !roleplay.ValidSlug(episode.Chapter) {
				http.Error(w, "invalid episode metadata request", http.StatusBadRequest)
				return
			}
		}
		keys, err := json.Marshal(input.Episodes)
		if err != nil {
			http.Error(w, "invalid episode metadata request", http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		writeContentJSON(ctx, w, r, db, "no-store", catalog.RoleplayActivityMetadata, keys, input.Region)
	}
}
