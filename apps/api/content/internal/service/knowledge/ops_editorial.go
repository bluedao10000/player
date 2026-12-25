package knowledge

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"folio.local/apps/agent/roleplay"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrOpsInvalid       = errors.New("invalid editorial input")
	ErrOpsNotFound      = errors.New("editorial item not found")
	ErrOpsConflict      = errors.New("editorial revision or identity conflict")
	ErrOpsKeyConflict   = errors.New("idempotency key already used for a different operation")
	ErrOpsUnprepared    = errors.New("episode editorial source or draft is incomplete")
	ErrOpsDomesticAired = errors.New("verified domestic air time required")
)

type OpsEpisodeKey struct {
	Work    string `json:"work"`
	Chapter string `json:"chapter"`
}

func (key OpsEpisodeKey) valid() bool {
	return len(key.Work) <= 160 && len(key.Chapter) <= 160 && validEpisodeKey(key.Work, key.Chapter)
}

type OpsEditorialState struct {
	DraftRevision         int64             `json:"draftRevision"`
	ReleaseRevision       int64             `json:"releaseRevision"`
	ReleasedDraftRevision *int64            `json:"releasedDraftRevision,omitempty"`
	Live                  bool              `json:"live"`
	NeedsReading          bool              `json:"needsReading"`
	Body                  *EpisodeDraftBody `json:"body"`
}

type OpsActor struct {
	Email string
	Key   string
}

type OpsBind struct {
	Work           string `json:"work"`
	ExternalWorkID string `json:"externalWorkId"`
	Title          string `json:"title"`
}

type OpsSave struct {
	OpsEpisodeKey
	DraftRevision *int64            `json:"draftRevision"`
	Body          *EpisodeDraftBody `json:"body"`
}

type OpsPublish struct {
	OpsEpisodeKey
	DraftRevision   int64  `json:"draftRevision"`
	ReleaseRevision *int64 `json:"releaseRevision"`
}

type OpsWithdraw struct {
	OpsEpisodeKey
	ReleaseRevision int64 `json:"releaseRevision"`
}

func ReadOpsEditorialState(ctx context.Context, db *pgxpool.Pool, key OpsEpisodeKey) (OpsEditorialState, error) {
	if !key.valid() {
		return OpsEditorialState{}, ErrOpsInvalid
	}
	return readOpsEditorialState(ctx, db, key)
}

func readOpsEditorialState(ctx context.Context, db rowQuerier, key OpsEpisodeKey) (OpsEditorialState, error) {
	var state OpsEditorialState
	err := db.QueryRow(ctx, `
WITH latest AS (
    SELECT r.revision,r.draft_revision,r.publication IS NOT NULL AS published
    FROM knowledge_episode_revisions r WHERE (r.work,r.chapter)=($1,$2) ORDER BY r.revision DESC LIMIT 1
), known AS (
    SELECT slug AS work FROM published_worlds WHERE slug=$1
    UNION
    SELECT e.work FROM knowledge_editorial_works e LEFT JOIN works w ON w.id=e.legacy_work_id
    WHERE e.work=$1 AND (e.legacy_work_id IS NULL OR w.active)
)
SELECT coalesce(d.revision,0),coalesce(r.revision,0),r.draft_revision,
       coalesce(r.published,false) AND coalesce(p.published,false)
       AND EXISTS(SELECT FROM knowledge_content_pages WHERE work=$1 AND page='roleplay/'||$2)
       AND EXISTS(SELECT FROM knowledge_content_pages WHERE work=$1 AND page='chapter/'||$2),
       NOT EXISTS(SELECT FROM published_worlds w JOIN companion_published_members m ON m.v=w.version_id
           WHERE w.slug=$1 AND m.slug=$2 AND m.episode > 0),d.body
FROM known
LEFT JOIN knowledge_episode_drafts d ON (d.work,d.chapter)=(known.work,$2)
LEFT JOIN latest r ON true
LEFT JOIN knowledge_content_publications p ON p.work=known.work`, key.Work, key.Chapter).
		Scan(&state.DraftRevision, &state.ReleaseRevision, &state.ReleasedDraftRevision, &state.Live, &state.NeedsReading, &state.Body)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrOpsNotFound
	}
	return state, err
}

func BindOpsWork(ctx context.Context, db *pgxpool.Pool, actor OpsActor, input OpsBind) (json.RawMessage, error) {
	if len(input.Work) > 160 || !worldSlug.MatchString(input.Work) || !bangumiSubjectID(input.ExternalWorkID) ||
		strings.TrimSpace(input.Title) == "" || len(input.Title) > 4096 {
		return nil, ErrOpsInvalid
	}
	return opsMutation(ctx, db, actor, "bind", input.Work, input, func(tx pgx.Tx) (any, error) {
		work, err := bindEditorialWork(ctx, tx, input.Work, "", input.ExternalWorkID, input.Title, true)
		var dbError *pgconn.PgError
		switch {
		case errors.Is(err, errEditorialSourceMissing):
			return nil, ErrOpsUnprepared
		case errors.Is(err, errEditorialBindingConflict), errors.As(err, &dbError) && dbError.Code == "23505":
			return nil, ErrOpsConflict
		default:
			return struct {
				Work string `json:"work"`
			}{work.Work}, safeEditorialError(err)
		}
	})
}

func SaveOpsEpisode(ctx context.Context, db *pgxpool.Pool, actor OpsActor, input OpsSave) (json.RawMessage, error) {
	if !input.valid() || input.DraftRevision == nil || *input.DraftRevision < 0 || input.Body == nil {
		return nil, ErrOpsInvalid
	}
	return opsMutation(ctx, db, actor, "save", input.Work, input, func(tx pgx.Tx) (any, error) {
		if _, err := readOpsEditorialState(ctx, tx, input.OpsEpisodeKey); err != nil {
			return nil, err
		}
		if _, err := saveEpisodeDraft(ctx, tx, input.Work, input.Chapter, *input.DraftRevision, *input.Body, false); err != nil {
			if errors.Is(err, errEpisodeDraftConflict) {
				return nil, ErrOpsConflict
			}
			return nil, err
		}
		return readOpsEditorialState(ctx, tx, input.OpsEpisodeKey)
	})
}

func PublishOpsEpisode(ctx context.Context, db *pgxpool.Pool, actor OpsActor, input OpsPublish) (json.RawMessage, error) {
	if !input.valid() || input.DraftRevision <= 0 || input.ReleaseRevision == nil || *input.ReleaseRevision < 0 {
		return nil, ErrOpsInvalid
	}
	return opsMutation(ctx, db, actor, "publish", input.Work, input, func(tx pgx.Tx) (any, error) {
		if err := requireOpsDraftRevision(ctx, tx, input.OpsEpisodeKey, input.DraftRevision); err != nil {
			return nil, err
		}
		state, err := readOpsEditorialState(ctx, tx, input.OpsEpisodeKey)
		if err != nil {
			return nil, err
		}
		if state.ReleaseRevision != *input.ReleaseRevision || state.DraftRevision != input.DraftRevision {
			return nil, ErrOpsConflict
		}
		source, err := verifiedOpsAirTime(ctx, tx, input.OpsEpisodeKey, state)
		if err != nil {
			return nil, err
		}
		if _, err := releaseEpisode(ctx, tx, input.Work, input.Chapter, *input.ReleaseRevision, input.DraftRevision, source); err != nil {
			return nil, safeEditorialError(err)
		}
		return readOpsEditorialState(ctx, tx, input.OpsEpisodeKey)
	})
}

func WithdrawOpsEpisode(ctx context.Context, db *pgxpool.Pool, actor OpsActor, input OpsWithdraw) (json.RawMessage, error) {
	if !input.valid() || input.ReleaseRevision <= 0 {
		return nil, ErrOpsInvalid
	}
	return opsMutation(ctx, db, actor, "withdraw", input.Work, input, func(tx pgx.Tx) (any, error) {
		state, err := readOpsEditorialState(ctx, tx, input.OpsEpisodeKey)
		if err != nil {
			return nil, err
		}
		if state.ReleaseRevision != input.ReleaseRevision || state.ReleasedDraftRevision == nil {
			return nil, ErrOpsConflict
		}
		if _, err := releaseEpisode(ctx, tx, input.Work, input.Chapter, input.ReleaseRevision, 0, nil); err != nil {
			return nil, safeEditorialError(err)
		}
		return readOpsEditorialState(ctx, tx, input.OpsEpisodeKey)
	})
}

func PrepareOpsEpisode(ctx context.Context, db *pgxpool.Pool, key OpsEpisodeKey, revision int64) (roleplay.Publication, string, error) {
	var publication roleplay.Publication
	var intro string
	if !key.valid() || revision <= 0 {
		return publication, intro, ErrOpsInvalid
	}
	err := pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		state, err := readOpsEditorialState(ctx, tx, key)
		if err != nil {
			return err
		}
		if state.Body == nil {
			return ErrOpsNotFound
		}
		if revision != state.DraftRevision {
			return ErrOpsConflict
		}
		var reading *collectedReading
		publication, _, reading, err = prepareEpisode(ctx, tx, EpisodeDraft{Work: key.Work, Chapter: key.Chapter, Revision: revision, Body: *state.Body}, 0)
		if err != nil {
			return safeEditorialError(err)
		}
		if reading != nil {
			intro = reading.Introduction
			return nil
		}
		return tx.QueryRow(ctx, `SELECT coalesce(m.card->>'intro','')
FROM published_worlds w JOIN companion_published_members m ON m.v=w.version_id
WHERE (w.slug,m.slug)=($1,$2)`, key.Work, key.Chapter).Scan(&intro)
	})
	return publication, intro, err
}

func requireOpsDraftRevision(ctx context.Context, tx pgx.Tx, key OpsEpisodeKey, expected int64) error {
	if err := lockEpisodeDraft(ctx, tx, key.Work, key.Chapter); err != nil {
		return err
	}
	var revision int64
	err := tx.QueryRow(ctx, `SELECT revision FROM knowledge_episode_drafts WHERE (work,chapter)=($1,$2) FOR UPDATE`,
		key.Work, key.Chapter).Scan(&revision)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if revision != expected {
		return ErrOpsConflict
	}
	return nil
}

func verifiedOpsAirTime(ctx context.Context, tx pgx.Tx, key OpsEpisodeKey, state OpsEditorialState) (*episodeReleaseSource, error) {
	at := state.Body.Regions["cn"]
	if at.IsZero() || at.After(time.Now()) {
		return nil, ErrOpsDomesticAired
	}
	rows, err := tx.Query(ctx, `
WITH bound AS (
    SELECT external_work_id AS id FROM knowledge_editorial_works WHERE work=$1
), canonical AS (
    SELECT DISTINCT s.external_id AS id
    FROM work_worlds w JOIN work_sources s USING(work_id)
    WHERE w.slug=$1 AND s.provider='bangumi'
      AND NOT EXISTS(SELECT FROM work_sources other JOIN works k ON k.id=other.work_id AND k.active
                     WHERE other.provider='bangumi' AND other.external_id=s.external_id AND other.work_id<>s.work_id)
)
SELECT r.source_url,r.fetched_at,r.payload->>'aired_at'
FROM anime_follow_records r
WHERE r.external_work_id IN (
    SELECT id FROM bound
    UNION ALL SELECT min(id) FROM canonical WHERE NOT EXISTS(SELECT FROM bound) HAVING count(*)=1
) AND r.source IN ('bangumi','bangumi-data') AND r.episode=$2 AND lower(r.region)='cn' AND r.kind='schedule'
  AND r.payload->>'status'='aired' AND jsonb_typeof(r.payload->'aired_at')='string'
ORDER BY r.fetched_at DESC,r.source,r.scope,r.record_key`, key.Work, state.Body.Episode)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var source episodeReleaseSource
		var raw string
		if err := rows.Scan(&source.URL, &source.FetchedAt, &raw); err != nil {
			return nil, err
		}
		stamp, err := time.Parse(time.RFC3339Nano, raw)
		if err == nil && stamp.Equal(at) && validCollectedURL(source.URL) {
			return &source, nil
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Preserve the verified regional date when correcting established editorial content.
	var earlier string
	err = tx.QueryRow(ctx, `
SELECT publication#>>'{regions,cn}' FROM knowledge_episode_revisions
WHERE (work,chapter)=($1,$2) AND (publication->>'episode')::integer=$3 AND publication#>>'{regions,cn}' IS NOT NULL
ORDER BY revision DESC LIMIT 1`, key.Work, key.Chapter, state.Body.Episode).Scan(&earlier)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	stamp, err := time.Parse(time.RFC3339Nano, earlier)
	if err == nil && stamp.Equal(at) {
		return nil, nil
	}
	return nil, ErrOpsDomesticAired
}

func safeEditorialError(err error) error {
	var dbError *pgconn.PgError
	if err == nil || errors.As(err, &dbError) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return fmt.Errorf("%w: %v", ErrOpsUnprepared, err)
}

func opsMutation(ctx context.Context, db *pgxpool.Pool, actor OpsActor, operation, work string, input any, apply func(pgx.Tx) (any, error)) (json.RawMessage, error) {
	payload, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(payload)
	var result json.RawMessage
	err = repeatableTransaction(ctx, db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
INSERT INTO knowledge_ops_receipts(actor,request_key,operation,request_digest) VALUES ($1,$2,$3,$4)
ON CONFLICT(actor,request_key) DO NOTHING`, actor.Email, actor.Key, operation, digest[:])
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var savedOperation string
			var savedDigest []byte
			err := tx.QueryRow(ctx, `
SELECT operation,request_digest,response FROM knowledge_ops_receipts WHERE (actor,request_key)=($1,$2)`,
				actor.Email, actor.Key).Scan(&savedOperation, &savedDigest, &result)
			if err != nil {
				return err
			}
			if savedOperation != operation || !bytes.Equal(savedDigest, digest[:]) {
				return ErrOpsKeyConflict
			}
			if len(result) == 0 {
				return errors.New("incomplete editorial receipt")
			}
			return nil
		}
		if err := lockContentWork(ctx, tx, work); err != nil {
			return err
		}
		value, err := apply(tx)
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
UPDATE knowledge_ops_receipts SET response=$3 WHERE (actor,request_key)=($1,$2) RETURNING response`,
			actor.Email, actor.Key, value).Scan(&result)
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}
