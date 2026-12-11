package follow

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type record struct {
	Key     string  `json:"record_key"`
	Work    string  `json:"external_work_id"`
	Year    *int    `json:"season_year"`
	Season  *string `json:"season"`
	Episode *int    `json:"episode"`
	Region  string  `json:"region"`
	Kind    string  `json:"kind"`
	URL     string  `json:"source_url"`
	Payload any     `json:"payload"`
}

type snapshot struct {
	Records   []record
	ETag      string
	Unchanged bool
}

type fetch func(ctx context.Context, etag string) (snapshot, error)

type store struct{ db *pgxpool.Pool }

func (s store) collect(ctx context.Context, source, scope string, load fetch) error {
	var started time.Time
	var etag string
	if err := s.db.QueryRow(ctx, `SELECT clock_timestamp(), coalesce(
		(SELECT etag FROM anime_follow_source_status WHERE source=$1 AND scope=$2), '')`,
		source, scope).Scan(&started, &etag); err != nil {
		return err
	}
	result, fetchErr := load(ctx, etag)
	records, err := json.Marshal(result.Records)
	if err != nil {
		fetchErr = errors.Join(fetchErr, err)
	}

	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
	defer cancel()
	saveErr := pgx.BeginFunc(saveCtx, s.db, func(tx pgx.Tx) error {
		// Serialize successful appends so the identity cursor follows commit order.
		if _, err := tx.Exec(saveCtx, `SELECT pg_advisory_xact_lock(82045105)`); err != nil {
			return err
		}
		var failure *string
		if fetchErr != nil {
			message := fetchErr.Error()
			failure = &message
		}
		var fetched *time.Time
		var accepted bool
		err := tx.QueryRow(saveCtx, updateStatus, source, scope, started, failure, result.ETag).Scan(&fetched, &accepted)
		if err != nil || !accepted || result.Unchanged || len(result.Records) == 0 {
			return err
		}
		_, err = tx.Exec(saveCtx, updateRecords, source, scope, *fetched, records)
		return err
	})
	return errors.Join(fetchErr, saveErr)
}

func (s store) pendingEpisodes(ctx context.Context, scope string) (map[int]bool, error) {
	rows, err := s.db.Query(ctx, `
		SELECT split_part(r.record_key, ':', 1)::int
		FROM anime_follow_records r JOIN anime_follow_source_status st USING (source, scope)
		WHERE r.source='bangumi' AND r.scope=$1 AND r.kind='schedule'
		  AND r.fetched_at=st.last_success_at AND r.payload->>'status' <> 'date_passed'`, scope)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int])
	if err != nil {
		return nil, err
	}
	pending := make(map[int]bool, len(ids))
	for _, id := range ids {
		pending[id] = true
	}
	return pending, nil
}

const updateStatus = `
INSERT INTO anime_follow_source_status AS st
    (source, scope, last_attempt_at, last_success_at, last_success_started_at, error, etag)
VALUES ($1, $2, $3, CASE WHEN $4::text IS NULL THEN clock_timestamp() END,
        CASE WHEN $4::text IS NULL THEN $3::timestamptz END, $4,
        CASE WHEN $4::text IS NULL THEN nullif($5, '') END)
ON CONFLICT (source, scope) DO UPDATE SET
    last_attempt_at=greatest(st.last_attempt_at, excluded.last_attempt_at),
    error=CASE WHEN excluded.last_attempt_at >= st.last_attempt_at THEN excluded.error ELSE st.error END,
    last_success_at=CASE WHEN excluded.last_success_started_at >= coalesce(st.last_success_started_at, '-infinity')
                         THEN excluded.last_success_at ELSE st.last_success_at END,
    last_success_started_at=greatest(st.last_success_started_at, excluded.last_success_started_at),
    etag=CASE WHEN excluded.last_success_started_at >= coalesce(st.last_success_started_at, '-infinity')
              THEN excluded.etag ELSE st.etag END
RETURNING last_success_at, $4::text IS NULL AND coalesce(last_success_started_at = $3, false)`

const updateRecords = `
WITH incoming AS (
    SELECT $1::text AS source, $2::text AS scope, i.*, $3::timestamptz AS fetched_at,
           (SELECT min(w.id::text)::uuid FROM work_sources ws JOIN works w ON w.id=ws.work_id
            WHERE ws.provider='bangumi' AND ws.external_id=i.external_work_id AND w.active
            HAVING count(DISTINCT w.id)=1) AS work_id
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
