package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type OpsInventory struct {
	Works []OpsInventoryWork `json:"works"`
}

type OpsInventoryWork struct {
	Work           string                `json:"work"`
	Title          string                `json:"title"`
	ExternalWorkID *string               `json:"externalWorkId,omitempty"`
	UpdatedAt      time.Time             `json:"updatedAt"`
	Active         bool                  `json:"active"`
	Episodes       []OpsInventoryEpisode `json:"episodes"`
}

type OpsInventoryEpisode struct {
	Episode          int        `json:"episode"`
	Chapter          string     `json:"chapter"`
	Live             bool       `json:"live"`
	Withdrawn        bool       `json:"withdrawn"`
	Revision         int64      `json:"revision"`
	AiredAt          *time.Time `json:"airedAt,omitempty"`
	HasCatalogueCopy bool       `json:"hasCatalogueCopy"`
}

func ReadOpsInventory(ctx context.Context, db *pgxpool.Pool) (OpsInventory, error) {
	result := OpsInventory{Works: []OpsInventoryWork{}}
	rows, err := db.Query(ctx, opsInventoryQuery)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var work OpsInventoryWork
		if err := rows.Scan(&work.Work, &work.Title, &work.ExternalWorkID, &work.UpdatedAt, &work.Active, &work.Episodes); err != nil {
			return result, err
		}
		result.Works = append(result.Works, work)
	}
	return result, rows.Err()
}

const opsInventoryQuery = `
WITH canonical_owners AS (
    SELECT DISTINCT s.external_id, s.work_id
    FROM work_sources s JOIN works w ON w.id=s.work_id AND w.active
    WHERE s.provider='bangumi' AND s.external_id ~ '^[1-9][0-9]{0,18}$'
), unique_ids AS (
    SELECT external_id FROM canonical_owners GROUP BY external_id HAVING count(*)=1
), unambiguous_legacy AS (
    SELECT c.work_id, min(c.external_id) AS external_id
    FROM canonical_owners c
    WHERE NOT EXISTS (SELECT FROM knowledge_editorial_works e
        WHERE e.external_work_id=c.external_id AND e.legacy_work_id IS DISTINCT FROM c.work_id)
    GROUP BY c.work_id HAVING count(*)=1 AND min(c.external_id) IN (SELECT external_id FROM unique_ids)
), known_works AS (
    SELECT c.slug AS work,c.name AS title,coalesce(e.external_work_id,s.external_id) AS external_id,
           greatest(w.updated_at,c.published_at,e.source_fetched_at) AS updated_at,w.active
    FROM work_worlds c JOIN works w ON w.id=c.work_id
    LEFT JOIN knowledge_editorial_works e ON e.legacy_work_id=c.work_id
    LEFT JOIN unambiguous_legacy s ON s.work_id=c.work_id
    WHERE w.active OR e.work IS NOT NULL
    UNION ALL
    SELECT e.work,e.title,e.external_work_id,e.source_fetched_at,
           e.legacy_work_id IS NULL OR coalesce(w.active,false)
    FROM knowledge_editorial_works e LEFT JOIN works w ON w.id=e.legacy_work_id
    WHERE NOT EXISTS (SELECT FROM work_worlds c WHERE c.work_id=e.legacy_work_id)
), catalogue AS (
    SELECT w.slug AS work,m.slug AS chapter,m.episode
    FROM published_worlds w JOIN companion_published_members m ON m.v=w.version_id
    WHERE m.episode > 0
), heads AS (
    SELECT DISTINCT ON (r.work,r.chapter) r.work,r.chapter,r.revision,r.publication
    FROM knowledge_episode_revisions r JOIN known_works k USING (work)
    ORDER BY r.work,r.chapter,r.revision DESC
), released AS (
    SELECT DISTINCT ON (r.work,r.chapter) r.work,r.chapter,
           (r.publication->>'episode')::integer AS episode,r.publication#>>'{regions,cn}' AS aired_at
    FROM knowledge_episode_revisions r JOIN known_works k USING (work)
    WHERE r.publication IS NOT NULL
    ORDER BY r.work,r.chapter,r.revision DESC
), episodes AS (
    SELECT coalesce(c.work,r.work) AS work,coalesce(c.chapter,r.chapter) AS chapter,
           coalesce(r.episode,c.episode) AS episode,c.chapter IS NOT NULL AS catalogue,r.aired_at
    FROM catalogue c FULL JOIN released r USING (work,chapter)
)
SELECT k.work,k.title,k.external_id,k.updated_at,k.active,
       coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
         'episode',e.episode,'chapter',e.chapter,'revision',coalesce(h.revision,0),
         'live',h.publication IS NOT NULL AND coalesce(p.published,false) AND rp.page IS NOT NULL AND cp.page IS NOT NULL AND k.active,
         'withdrawn',h.revision IS NOT NULL AND h.publication IS NULL,
         'airedAt',e.aired_at,'hasCatalogueCopy',e.catalogue
       )) ORDER BY e.episode,e.chapter) FILTER (WHERE e.chapter IS NOT NULL),'[]'::jsonb)
FROM known_works k LEFT JOIN episodes e USING(work)
LEFT JOIN heads h ON (h.work,h.chapter)=(e.work,e.chapter)
LEFT JOIN knowledge_content_publications p ON p.work=k.work
LEFT JOIN knowledge_content_pages rp ON rp.work=k.work AND rp.page='roleplay/'||e.chapter
LEFT JOIN knowledge_content_pages cp ON cp.work=k.work AND cp.page='chapter/'||e.chapter
GROUP BY k.work,k.title,k.external_id,k.updated_at,k.active
ORDER BY k.work`

type OpsSourceRecord struct {
	Key     string          `json:"record_key"`
	Work    string          `json:"external_work_id"`
	Year    *int            `json:"season_year,omitempty"`
	Season  *string         `json:"season,omitempty"`
	Episode *int            `json:"episode,omitempty"`
	Region  string          `json:"region"`
	Kind    string          `json:"kind"`
	URL     string          `json:"source_url"`
	Payload json.RawMessage `json:"payload"`
}

type OpsIngest struct {
	Source  string            `json:"source"`
	Scope   string            `json:"scope"`
	Records []OpsSourceRecord `json:"records"`
}

var ErrOpsInvalidSource = errors.New("invalid ops source records")

func bangumiSubjectID(value string) bool {
	id, err := strconv.ParseInt(value, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == value
}

func (input OpsIngest) valid() bool {
	subject, episodeScope := strings.CutPrefix(input.Scope, "episodes:")
	switch input.Source {
	case "bangumi":
		if input.Scope != "calendar" && (!episodeScope || !bangumiSubjectID(subject)) {
			return false
		}
	case "bangumi-data":
		if input.Scope != "current" {
			return false
		}
	default:
		return false
	}
	if input.Records == nil {
		return false
	}
	keys := make(map[string]bool, len(input.Records))
	for _, record := range input.Records {
		if strings.TrimSpace(record.Key) == "" || keys[record.Key] ||
			!bangumiSubjectID(record.Work) || (episodeScope && record.Work != subject) ||
			strings.TrimSpace(record.Region) == "" || !validCollectedURL(record.URL) ||
			len(record.Payload) == 0 || record.Payload[0] != '{' ||
			(record.Episode != nil && (*record.Episode <= 0 || *record.Episode > 2147483647)) ||
			(record.Year != nil && (*record.Year <= 0 || *record.Year > 2147483647)) {
			return false
		}
		if record.Season != nil {
			switch *record.Season {
			case "WINTER", "SPRING", "SUMMER", "FALL":
			default:
				return false
			}
		}
		switch record.Kind {
		case "work", "popularity":
			if record.Episode != nil {
				return false
			}
		case "episode":
			if record.Episode == nil {
				return false
			}
		case "schedule":
		default:
			return false
		}
		keys[record.Key] = true
	}
	return true
}

func IngestOpsSources(ctx context.Context, db *pgxpool.Pool, input OpsIngest) error {
	if !input.valid() {
		return ErrOpsInvalidSource
	}
	records, err := json.Marshal(input.Records)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		// Keep the source history cursor in commit order, including during handoff.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(82045105)`); err != nil {
			return err
		}
		var fetched time.Time
		err := tx.QueryRow(ctx, `
INSERT INTO anime_follow_source_status(source,scope,last_attempt_at,last_success_at,last_success_started_at)
VALUES ($1,$2,statement_timestamp(),statement_timestamp(),statement_timestamp())
ON CONFLICT(source,scope) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,last_success_at=excluded.last_success_at,
    last_success_started_at=excluded.last_success_started_at,error=NULL,etag=NULL
RETURNING last_success_at`, input.Source, input.Scope).Scan(&fetched)
		if err != nil || len(input.Records) == 0 {
			return err
		}
		_, err = tx.Exec(ctx, opsUpdateSourceRecords, input.Source, input.Scope, fetched, records)
		return err
	})
}

// Adapted from the collection store so changes compare the complete normalized record.
const opsUpdateSourceRecords = `
WITH incoming AS (
    SELECT $1::text AS source, $2::text AS scope, i.*, $3::timestamptz AS fetched_at,
           coalesce((SELECT e.legacy_work_id FROM knowledge_editorial_works e
                     JOIN works w ON w.id=e.legacy_work_id AND w.active
                     WHERE e.external_work_id=i.external_work_id),
                    (SELECT min(w.id::text)::uuid FROM work_sources ws JOIN works w ON w.id=ws.work_id
                     WHERE ws.provider='bangumi' AND ws.external_id=i.external_work_id AND w.active
                     HAVING count(DISTINCT w.id)=1)) AS work_id
    FROM jsonb_to_recordset($4::jsonb) AS i(record_key text, external_work_id text,
        season_year int, season text, episode int, region text, kind text, source_url text, payload jsonb)
), changes AS (
    INSERT INTO anime_follow_changes(source, scope, record_key, external_work_id, work_id,
        season_year, season, episode, region, kind, source_url, fetched_at, previous, payload)
    SELECT i.source, i.scope, i.record_key, i.external_work_id, i.work_id,
        i.season_year, i.season, i.episode, i.region, i.kind, i.source_url, i.fetched_at, old.payload, i.payload
    FROM incoming i LEFT JOIN anime_follow_records old USING (source, scope, record_key)
    WHERE (old.external_work_id, old.work_id, old.season_year, old.season, old.episode, old.region,
           old.kind, old.source_url, old.payload)
          IS DISTINCT FROM
          (i.external_work_id, i.work_id, i.season_year, i.season, i.episode, i.region,
           i.kind, i.source_url, i.payload)
    ORDER BY i.external_work_id, i.episode NULLS FIRST, i.record_key
)
INSERT INTO anime_follow_records(source, scope, record_key, external_work_id, work_id,
    season_year, season, episode, region, kind, source_url, fetched_at, payload)
SELECT source, scope, record_key, external_work_id, work_id, season_year, season, episode,
       region, kind, source_url, fetched_at, payload FROM incoming
ON CONFLICT (source, scope, record_key) DO UPDATE SET
    external_work_id=excluded.external_work_id, work_id=excluded.work_id, season_year=excluded.season_year,
    season=excluded.season, episode=excluded.episode, region=excluded.region, kind=excluded.kind,
    source_url=excluded.source_url, fetched_at=excluded.fetched_at, payload=excluded.payload`
