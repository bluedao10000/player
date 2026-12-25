package content

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const weeklyUpdatesQuery = `WITH aired AS (
 SELECT p.work, p.body->>'chapter' AS chapter,
   w.body#>>'{work,title}' AS work_name, c.body#>>'{chapter,href}' AS href,
   (p.body->>'episode')::integer AS episode,
   -- Match the roleplay gate: JP releases open here at publication, not at broadcast.
   (CASE
      WHEN $1::text='global' AND p.body->'regions' ? 'global' THEN p.body#>>'{regions,global}'
      WHEN $1::text='global' AND p.body#>>'{regions,jp}' IS NOT NULL AND p.body->>'jpPublishedAt' IS NOT NULL
        AND p.page='roleplay/'||(p.body->>'chapter') AND p.work=p.body->>'work'
        AND p.body->'scenes' @> '[{}]'::jsonb
        THEN greatest((p.body#>>'{regions,jp}')::timestamptz,(p.body->>'jpPublishedAt')::timestamptz)::text
      WHEN $1::text='global' THEN NULL
      WHEN p.body->'regions' ? 'jp' AND p.body ? 'jpPublishedAt'
         THEN p.body->>'jpPublishedAt' ELSE p.body->'regions'->>$1 END)::timestamptz AS aired_at
 FROM knowledge_content_pages p
 JOIN knowledge_content_publications publication ON publication.work=p.work AND publication.published
 JOIN knowledge_content_pages w ON w.work=p.work AND w.page='world'
 JOIN knowledge_content_pages c ON c.work=p.work AND c.page='chapter/'||(p.body->>'chapter')
 WHERE p.page LIKE 'roleplay/%'
)
SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object(
 'work',work,'chapter',chapter,'workName',work_name,'episode',episode,'href',href,'airedAt',aired_at,
 'status',CASE WHEN aired_at<=$4 THEN 'aired' ELSE 'scheduled' END
) ORDER BY aired_at,work,episode,chapter),'[]'))
FROM aired WHERE aired_at >= $2 AND aired_at < $3 AND work_name IS NOT NULL AND href IS NOT NULL`

func weeklyUpdates(db *pgxpool.Pool, clock func() time.Time) http.HandlerFunc {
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
		writeContentJSON(ctx, w, r, db, "no-cache", weeklyUpdatesQuery, region, start, end, now)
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
