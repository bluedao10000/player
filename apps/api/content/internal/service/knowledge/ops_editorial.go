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
	"folio.local/apps/api/content/internal/repository/queries/ops"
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
	err := db.QueryRow(ctx, ops.ReadEditorialState, key.Work, key.Chapter).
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
	body, err := opsMutation(ctx, db, actor, "publish", input.Work, input, func(tx pgx.Tx) (any, error) {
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
	if err == nil {
		ScheduleChatSuggestions(db, input.Work)
	}
	return body, err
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
		return tx.QueryRow(ctx, ops.ReadEpisodeIntro, key.Work, key.Chapter).Scan(&intro)
	})
	return publication, intro, err
}

func requireOpsDraftRevision(ctx context.Context, tx pgx.Tx, key OpsEpisodeKey, expected int64) error {
	if err := lockEpisodeDraft(ctx, tx, key.Work, key.Chapter); err != nil {
		return err
	}
	var revision int64
	err := tx.QueryRow(ctx, ops.LockDraftRevision,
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
	rows, err := tx.Query(ctx, ops.ReadScheduleEvidence, key.Work, state.Body.Episode)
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
	err = tx.QueryRow(ctx, ops.ReadPreviousAirTime, key.Work, key.Chapter, state.Body.Episode).Scan(&earlier)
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
		tag, err := tx.Exec(ctx, ops.InsertReceipt, actor.Email, actor.Key, operation, digest[:])
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var savedOperation string
			var savedDigest []byte
			err := tx.QueryRow(ctx, ops.ReadReceipt,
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
		return tx.QueryRow(ctx, ops.WriteReceiptResponse,
			actor.Email, actor.Key, value).Scan(&result)
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}
