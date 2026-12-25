package content

import (
	"context"
	"net/http"
	"time"

	"folio.local/apps/api/content/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5/pgxpool"
)

func weeklyUpdates(db *pgxpool.Pool, clock func() time.Time, pilot ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		region := r.URL.Query().Get("region")
		now := clock()
		start, end, ok := broadcastWeek(now, region)
		if !ok {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "region must be cn or global", http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		cache := "no-cache"
		if len(pilot) > 0 {
			cache = "no-store"
		} else {
			pilot = nil
		}
		writeContentJSON(ctx, w, r, db, cache, catalog.WeeklyUpdates, region, start, end, now, pilot)
	}
}

func broadcastWeek(now time.Time, region string) (time.Time, time.Time, bool) {
	switch region {
	case "global":
		now = now.UTC()
	case "cn":
		now = now.In(time.FixedZone("Asia/Shanghai", 8*60*60))
	default:
		return time.Time{}, time.Time{}, false
	}
	daysSinceMonday := (int(now.Weekday()) + 6) % 7
	start := time.Date(now.Year(), now.Month(), now.Day()-daysSinceMonday, 0, 0, 0, 0, now.Location())
	return start, start.AddDate(0, 0, 7), true
}
