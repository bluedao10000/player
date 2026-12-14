package content

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"time"

	"anime-agent/api/internal/repository/database"
	"github.com/jackc/pgx/v5/pgxpool"
)

const latestUpdatesQuery = `WITH eligible AS (
 SELECT p.work, p.body->>'chapter' AS chapter,
   w.body#>>'{work,title}' AS work_name, c.body#>>'{chapter,href}' AS href,
   w.body#>>'{work,hero_asset_key}' AS cover,
   (p.body->>'episode')::integer AS episode, (p.body->>'revision')::bigint AS revision,
   coalesce(p.body#>>'{regions,cn}',p.body->>'jpPublishedAt')::timestamptz AS aired_at,
   coalesce(p.first_cn_published_at,(p.body->>'jpPublishedAt')::timestamptz) AS first_cn_published_at
 FROM knowledge_content_pages p
 JOIN knowledge_content_publications publication ON publication.work=p.work AND publication.published
 JOIN knowledge_content_pages w ON w.work=p.work AND w.page='world'
 JOIN knowledge_content_pages c ON c.work=p.work AND c.page='chapter/'||(p.body->>'chapter')
 WHERE p.page='roleplay/'||(p.body->>'chapter') AND p.body->>'work'=p.work
   AND p.body->'scenes' @> '[{}]'::jsonb
   AND ((p.first_cn_published_at IS NOT NULL AND p.body#>>'{regions,cn}' IS NOT NULL)
     OR (p.body->'regions' ? 'jp' AND p.body->>'jpPublishedAt' IS NOT NULL))
   AND (cardinality($2::text[])=0 OR p.work=ANY($2))
   AND (cardinality($3::text[])=0 OR p.work||'/'||(p.body->>'chapter')=ANY($3))
), per_work AS (
 SELECT DISTINCT ON (work) *, greatest(aired_at,first_cn_published_at) AS available_at
 FROM eligible
 WHERE aired_at <= $1 AND first_cn_published_at <= $1 AND episode>0 AND revision>0 AND btrim(work_name)<>''
   AND (href='/work/'||work||'/chapter/'||chapter OR work='tidepost' AND href='/story/'||chapter)
 ORDER BY work, episode DESC, aired_at DESC, chapter
), latest AS (
 SELECT * FROM per_work ORDER BY available_at DESC, work LIMIT 12
)
SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
 'work',work,'chapter',chapter,'workName',work_name,'episode',episode,'href',href,'airedAt',aired_at,
 'status','aired','availableAt',available_at,'revision',revision,
 'image',CASE WHEN cover ~ '^(/art/([a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+\.(webp|jpe?g|png)|/i/([a-f0-9]{64}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}))$' THEN cover END
)) ORDER BY available_at DESC, work),'[]')) FROM latest`

func latestUpdates(db *pgxpool.Pool, clock func() time.Time) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if query.Get("region") != "cn" {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "region must be cn", http.StatusBadRequest)
			return
		}
		works, episodes := query["pilotWork"], query["pilotEpisode"]
		// A nil slice encodes SQL NULL. Empty arrays mean all published works.
		if works == nil {
			works = []string{}
		}
		if episodes == nil {
			episodes = []string{}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		body, err := database.ReadJSON(ctx, db, latestUpdatesQuery, clock(), works, episodes)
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
