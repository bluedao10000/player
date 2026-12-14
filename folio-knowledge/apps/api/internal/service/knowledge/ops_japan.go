package knowledge

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type JapanRelease struct {
	OpsEpisodeKey
	Subject         string           `json:"subject"`
	ExternalEpisode string           `json:"externalEpisode"`
	Title           string           `json:"title"`
	Date            string           `json:"date"`
	Summary         string           `json:"summary"`
	Body            EpisodeDraftBody `json:"body"`
}

// Bangumi supplies a calendar day, not a broadcast instant. Wait for the
// entire JST day to pass. Never infer a Chinese broadcast from this date.
func japanDate(raw string, now time.Time) (time.Time, bool) {
	d, err := time.ParseInLocation("2006-01-02", raw, time.FixedZone("JST", 9*3600))
	return d, err == nil && !now.Before(d.AddDate(0, 0, 1)) && now.Sub(d) < 366*24*time.Hour
}

// Create the first draft and first public revision together. Human drafts,
// corrections, withdrawals and domestic evidence have a separate lifecycle.
func PublishJapan(ctx context.Context, db *pgxpool.Pool, actor OpsActor, in JapanRelease) (json.RawMessage, error) {
	day, ok := japanDate(in.Date, time.Now())
	b := in.Body
	if !ok || !in.valid() || !bangumiSubjectID(in.Subject) || !bangumiSubjectID(in.ExternalEpisode) ||
		in.Chapter != fmt.Sprintf("episode-%d", b.Episode) || b.Episode < 1 || len(b.Regions) > 0 || b.Reading == nil ||
		len(b.Scenes) != 1 || strings.TrimSpace(in.Title) == "" || len([]rune(strings.TrimSpace(in.Summary))) < 60 {
		return nil, ErrOpsInvalid
	}
	return opsMutation(ctx, db, actor, "publish", in.Work, in, func(tx pgx.Tx) (any, error) {
		var src episodeReleaseSource
		err := tx.QueryRow(ctx, `
SELECT s.source_url,s.fetched_at FROM anime_follow_records s
JOIN anime_follow_records e ON e.source=s.source AND e.scope=s.scope AND e.external_work_id=s.external_work_id
 AND e.episode=s.episode AND e.source_url=s.source_url AND e.kind='episode' AND e.record_key=$3||':episode'
WHERE s.source='bangumi' AND s.scope='episodes:'||$1 AND s.external_work_id=$1 AND s.episode=$2
 AND s.record_key=$3||':schedule' AND s.kind='schedule' AND s.source_url='https://bgm.tv/ep/'||$3
 AND s.payload->>'air_date'=$4 AND s.payload->>'status'='date_passed' AND s.payload->>'regular'='true'
 AND e.payload->>'summary'=$5 AND EXISTS(
 SELECT FROM published_worlds w JOIN work_sources ws USING(work_id)
 WHERE w.slug=$6 AND ws.provider='bangumi' AND ws.external_id=$1)
 AND (SELECT count(*) FROM anime_follow_records a WHERE a.source=s.source AND a.scope=s.scope
 AND a.kind='episode' AND a.episode=s.episode)=1`, in.Subject, b.Episode, in.ExternalEpisode, in.Date, in.Summary, in.Work).Scan(&src.URL, &src.FetchedAt)
		if err != nil {
			return nil, fmt.Errorf("japan evidence: %w", err)
		}
		st, err := readOpsEditorialState(ctx, tx, in.OpsEpisodeKey)
		if err != nil {
			return nil, err
		}
		if !st.NeedsReading || st.Live || st.ReleaseRevision != 0 || st.DraftRevision != 0 {
			return nil, ErrOpsConflict
		}
		if _, err = bindEditorialWork(ctx, tx, in.Work, "", in.Subject, in.Title, true); err != nil {
			return nil, err
		}
		b.Regions = map[string]time.Time{"jp": day}
		if _, err = saveEpisodeDraft(ctx, tx, in.Work, in.Chapter, 0, b, false); err != nil {
			return nil, err
		}
		if _, err = releaseEpisode(ctx, tx, in.Work, in.Chapter, 0, 1, &src); err != nil {
			return nil, err
		}
		return readOpsEditorialState(ctx, tx, in.OpsEpisodeKey)
	})
}
