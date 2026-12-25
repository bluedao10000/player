package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"folio.local/apps/agent/roleplay"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type EpisodeDraftBody struct {
	Episode   int                  `json:"episode"`
	Regions   map[string]time.Time `json:"regions"`
	Scenes    []roleplay.Scene     `json:"scenes"`
	Editorial roleplay.Editorial   `json:"editorial"`
	Reading   *EpisodeReading      `json:"reading,omitempty"`
}

type EpisodeDraft struct {
	Work      string           `json:"work"`
	Chapter   string           `json:"chapter"`
	Revision  int64            `json:"revision"`
	UpdatedAt time.Time        `json:"updatedAt"`
	Body      EpisodeDraftBody `json:"body"`
}

type EpisodeRelease struct {
	Work          string          `json:"work"`
	Chapter       string          `json:"chapter"`
	Revision      int64           `json:"revision"`
	DraftRevision *int64          `json:"draftRevision,omitempty"`
	Href          string          `json:"href"`
	Published     bool            `json:"published"`
	ReleasedAt    time.Time       `json:"releasedAt"`
	Publication   json.RawMessage `json:"publication,omitempty"`
	Reading       json.RawMessage `json:"reading,omitempty"`
}

func validEpisodeKey(work, chapter string) bool {
	return worldSlug.MatchString(work) && worldSlug.MatchString(chapter)
}

var errEpisodeDraftConflict = errors.New("draft revision changed")

func SaveEpisodeDraft(ctx context.Context, db *pgxpool.Pool, work, chapter string, base int64, body EpisodeDraftBody) (EpisodeDraft, error) {
	draft := EpisodeDraft{Work: work, Chapter: chapter, Body: body}
	if !validEpisodeKey(work, chapter) || base < 0 {
		return draft, errors.New("expected work and chapter slugs and a nonnegative draft base revision")
	}
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var err error
		draft, err = saveEpisodeDraft(ctx, tx, work, chapter, base, body, true)
		return err
	})
	return draft, err
}

func saveEpisodeDraft(ctx context.Context, tx pgx.Tx, work, chapter string, base int64, body EpisodeDraftBody, allowPrevious bool) (EpisodeDraft, error) {
	draft := EpisodeDraft{Work: work, Chapter: chapter, Body: body}
	if err := lockEpisodeDraft(ctx, tx, work, chapter); err != nil {
		return draft, err
	}
	var unchanged bool
	err := tx.QueryRow(ctx, `SELECT revision, updated_at, body=$3::jsonb
FROM knowledge_episode_drafts WHERE work=$1 AND chapter=$2 FOR UPDATE`, work, chapter, body).Scan(&draft.Revision, &draft.UpdatedAt, &unchanged)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return draft, err
	}
	if unchanged && (draft.Revision == base || allowPrevious && draft.Revision-1 == base) {
		return draft, nil
	}
	if draft.Revision != base {
		return draft, fmt.Errorf("%w: expected %d, current %d", errEpisodeDraftConflict, base, draft.Revision)
	}
	err = tx.QueryRow(ctx, `INSERT INTO knowledge_episode_drafts AS d(work,chapter,revision,body)
VALUES ($1,$2,1,$3) ON CONFLICT (work,chapter) DO UPDATE
SET revision=d.revision+1, body=excluded.body, updated_at=clock_timestamp()
RETURNING revision, updated_at`, work, chapter, body).Scan(&draft.Revision, &draft.UpdatedAt)
	return draft, err
}

func lockEpisodeDraft(ctx context.Context, tx pgx.Tx, work, chapter string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1 || '/' || $2, 85212))`, work, chapter)
	return err
}

func ReadEpisodeDraft(ctx context.Context, db *pgxpool.Pool, work, chapter string) (EpisodeDraft, error) {
	return readEpisodeDraft(ctx, db, work, chapter)
}

type rowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func readEpisodeDraft(ctx context.Context, db rowQuerier, work, chapter string) (EpisodeDraft, error) {
	draft := EpisodeDraft{Work: work, Chapter: chapter}
	if !validEpisodeKey(work, chapter) {
		return draft, errors.New("expected work and chapter slugs")
	}
	err := db.QueryRow(ctx, `SELECT revision, body, updated_at FROM knowledge_episode_drafts
WHERE work=$1 AND chapter=$2`, work, chapter).Scan(&draft.Revision, &draft.Body, &draft.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		err = fmt.Errorf("no draft for %s/%s", work, chapter)
	}
	return draft, err
}

const episodeReleaseColumns = `work,chapter,revision,draft_revision,href,publication IS NOT NULL,released_at,publication,reading`

func scanEpisodeRelease(row pgx.Row) (EpisodeRelease, error) {
	var release EpisodeRelease
	err := row.Scan(&release.Work, &release.Chapter, &release.Revision, &release.DraftRevision,
		&release.Href, &release.Published, &release.ReleasedAt, &release.Publication, &release.Reading)
	return release, err
}

func ReadEpisodeRelease(ctx context.Context, db *pgxpool.Pool, work, chapter string, revision int64) (EpisodeRelease, error) {
	if !validEpisodeKey(work, chapter) || revision < 1 {
		return EpisodeRelease{}, errors.New("expected work and chapter slugs and a positive release revision")
	}
	release, err := scanEpisodeRelease(db.QueryRow(ctx, `SELECT `+episodeReleaseColumns+`
FROM knowledge_episode_revisions WHERE work=$1 AND chapter=$2 AND revision=$3`, work, chapter, revision))
	if errors.Is(err, pgx.ErrNoRows) {
		err = fmt.Errorf("release %d not found for %s/%s", revision, work, chapter)
	}
	return release, err
}

var errEpisodeSourceMissing = errors.New("catalogue chapter not found")

func episodeSource(ctx context.Context, db rowQuerier, work, chapter string, episode int) (href, title string, err error) {
	var sourceEpisode *int
	err = db.QueryRow(ctx, `SELECT m.episode,m.card->>'href',w.name FROM companion_published_members m
JOIN published_worlds w ON w.version_id=m.v WHERE w.slug=$1 AND m.slug=$2`, work, chapter).Scan(&sourceEpisode, &href, &title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", errEpisodeSourceMissing
	}
	if err != nil {
		return "", "", err
	}
	if sourceEpisode == nil || *sourceEpisode != episode || !strings.HasPrefix(href, "/") || strings.HasPrefix(href, "//") {
		return "", "", fmt.Errorf("episode %d does not match the published chapter %s/%s", episode, work, chapter)
	}
	return href, title, nil
}

func PreviewEpisode(ctx context.Context, db *pgxpool.Pool, work, chapter string) (EpisodeDraft, roleplay.Publication, string, error) {
	draft, err := ReadEpisodeDraft(ctx, db, work, chapter)
	if err != nil {
		return draft, roleplay.Publication{}, "", err
	}
	publication, href, _, err := prepareEpisode(ctx, db, draft, 0)
	return draft, publication, href, err
}

func prepareEpisode(ctx context.Context, db rowQuerier, draft EpisodeDraft, revision int64) (roleplay.Publication, string, *collectedReading, error) {
	p := roleplay.Publication{
		Work: draft.Work, Chapter: draft.Chapter, Revision: revision, Episode: draft.Body.Episode,
		Regions: draft.Body.Regions, Scenes: draft.Body.Scenes, Editorial: draft.Body.Editorial,
	}
	if err := validateEpisode(p); err != nil {
		return p, "", nil, err
	}
	href, title, reading, err := resolveEpisodeReading(ctx, db, draft)
	if err != nil {
		return p, "", nil, err
	}
	p.Title = title
	for i := range p.Editorial.Followups {
		followup := &p.Editorial.Followups[i]
		var earlier roleplay.Publication
		err := db.QueryRow(ctx, `SELECT publication FROM knowledge_episode_revisions
WHERE work=$1 AND chapter=$2 AND revision=$3 AND publication IS NOT NULL`,
			p.Work, followup.Chapter, followup.Revision).Scan(&earlier)
		if errors.Is(err, pgx.ErrNoRows) {
			return p, "", nil, fmt.Errorf("followup %d has no published source revision", i)
		}
		if err != nil {
			return p, "", nil, err
		}
		if earlier.Episode >= p.Episode || followup.PredictionIndex >= len(earlier.Editorial.Predictions) {
			return p, "", nil, fmt.Errorf("followup %d must reference a prediction from an earlier episode", i)
		}
		prediction := earlier.Editorial.Predictions[followup.PredictionIndex]
		followup.Prediction = &prediction
	}
	return p, href, reading, nil
}

func validateEpisode(p roleplay.Publication) error {
	if p.Episode < 1 || len(p.Regions) == 0 {
		return errors.New("provide an episode number and at least one regional air time")
	}
	for region, airedAt := range p.Regions {
		if (!validMarket(region) && !(region == "jp" && len(p.Regions) == 1)) || airedAt.IsZero() {
			return fmt.Errorf("invalid air time for region %q; use cn or the JP source schedule", region)
		}
	}
	if len(p.Scenes) == 0 {
		return errors.New("provide at least one playable scene")
	}
	validEvidence := func(anchors []roleplay.Evidence) bool {
		return len(anchors) > 0 && len(roleplay.PublicEvidence(anchors, p.Chapter)) == len(anchors)
	}
	seen := make(map[string]bool, len(p.Scenes))
	for _, scene := range p.Scenes {
		if !roleplay.ValidSlug(scene.ID) || seen[scene.ID] || !roleplay.ValidSlug(scene.Character) {
			return fmt.Errorf("invalid or duplicate scene identity %q", scene.ID)
		}
		seen[scene.ID] = true
		if !nonblank(scene.CharacterName, scene.Label, scene.Prompt, scene.Opening, scene.Disposition, scene.Situation, scene.Goal) {
			return fmt.Errorf("scene %q is missing a player-facing or character perspective field", scene.ID)
		}
		if !validEvidence(scene.Evidence) {
			return fmt.Errorf("scene %q needs source evidence for chapter %q", scene.ID, p.Chapter)
		}
		if scene.UnlockTurns != 0 && scene.UnlockTurns < 3 {
			return fmt.Errorf("scene %q needs at least three turns for staged disclosure", scene.ID)
		}
		for _, habit := range scene.InteractionHabits {
			if !nonblank(habit) {
				return fmt.Errorf("scene %q has a blank interaction habit", scene.ID)
			}
		}
		for mood, portrait := range scene.MoodPortraits {
			if !mood.Valid() || !nonblank(portrait) {
				return fmt.Errorf("scene %q has an invalid portrait for mood %q", scene.ID, mood)
			}
		}
		switch scene.Interaction {
		case "", roleplay.Emotion, roleplay.Intrigue:
		default:
			return fmt.Errorf("scene %q has an invalid interaction %q", scene.ID, scene.Interaction)
		}
		if scene.Voice != nil {
			if err := scene.Voice.Validate(p.Chapter); err != nil {
				return fmt.Errorf("scene %q: %w", scene.ID, err)
			}
		}
		for _, item := range scene.Knowledge {
			switch item.Kind {
			case "witnessed", "heard", "inferred", "unknown":
			default:
				return fmt.Errorf("scene %q has an invalid knowledge kind %q", scene.ID, item.Kind)
			}
			if !nonblank(item.Text) {
				return fmt.Errorf("scene %q has a blank knowledge item", scene.ID)
			}
			if item.Source != "" && (item.Kind != "heard" || !nonblank(item.Source)) {
				return fmt.Errorf("scene %q may name a source only for heard knowledge", scene.ID)
			}
		}
		if err := validatePredictions(scene.Predictions); err != nil {
			return fmt.Errorf("scene %q: %w", scene.ID, err)
		}
	}
	for i, fact := range p.Editorial.Facts {
		if !nonblank(fact.Text) || !validEvidence(fact.Evidence) {
			return fmt.Errorf("fact %d needs text and source evidence for chapter %q", i, p.Chapter)
		}
	}
	for i, commentary := range p.Editorial.Commentary {
		if !nonblank(commentary.Text) {
			return fmt.Errorf("commentary %d needs text", i)
		}
		switch commentary.Kind {
		case "":
			if commentary.Hook != "" || commentary.Setup != "" || commentary.Payoff != "" ||
				commentary.Question != "" || commentary.SceneID != "" ||
				len(commentary.SetupEvidence) != 0 || len(commentary.PayoffEvidence) != 0 {
				return fmt.Errorf("commentary %d needs a kind for structured fields", i)
			}
			if !validEvidence(commentary.Evidence) {
				return fmt.Errorf("commentary %d needs source evidence for chapter %q", i, p.Chapter)
			}
		case roleplay.Hype, roleplay.Heartbreak:
			if !seen[commentary.SceneID] || !nonblank(commentary.Hook, commentary.Setup, commentary.Payoff, commentary.Question) {
				return fmt.Errorf("commentary %d needs a hook, setup, payoff, question, and an existing scene", i)
			}
			if !validEvidence(commentary.PayoffEvidence) ||
				(len(commentary.SetupEvidence) != 0 && !validEvidence(commentary.SetupEvidence)) ||
				(len(commentary.Evidence) != 0 && !validEvidence(commentary.Evidence)) {
				return fmt.Errorf("commentary %d needs payoff evidence and may link only to chapter %q", i, p.Chapter)
			}
		default:
			return fmt.Errorf("commentary %d has invalid kind %q", i, commentary.Kind)
		}
	}
	if err := validatePredictions(p.Editorial.Predictions); err != nil {
		return err
	}
	for i, followup := range p.Editorial.Followups {
		requiresEvidence := followup.Outcome != "open" || len(followup.Evidence) != 0
		if !validEpisodeKey(p.Work, followup.Chapter) || followup.Revision < 1 || followup.PredictionIndex < 0 ||
			!nonblank(followup.Reason) || followup.Prediction != nil {
			return fmt.Errorf("followup %d needs a source revision, prediction index, and reason", i)
		}
		switch followup.Outcome {
		case "confirmed", "refuted", "open":
		default:
			return fmt.Errorf("followup %d has an invalid outcome %q", i, followup.Outcome)
		}
		if requiresEvidence && !validEvidence(followup.Evidence) {
			return fmt.Errorf("followup %d needs evidence for chapter %q", i, p.Chapter)
		}
	}
	return nil
}

func validatePredictions(predictions []roleplay.Prediction) error {
	for i, prediction := range predictions {
		if !nonblank(prediction.Title, prediction.Support, prediction.Counterpoint, prediction.Watch) {
			return fmt.Errorf("prediction %d needs a title, support, counterpoint, and observation to watch", i)
		}
	}
	return nil
}

func nonblank(values ...string) bool {
	for _, value := range values {
		if strings.TrimSpace(value) == "" {
			return false
		}
	}
	return true
}

// ReleaseEpisode uses a pinned draft and an expected episode release head. A
// zero draft revision records a withdrawal and keeps the chapter's legacy URL.
func ReleaseEpisode(ctx context.Context, db *pgxpool.Pool, work, chapter string, base, draftRevision int64) (EpisodeRelease, error) {
	var result EpisodeRelease
	if !validEpisodeKey(work, chapter) || base < 0 || draftRevision < 0 || (base == 0 && draftRevision == 0) {
		return result, errors.New("expected work and chapter slugs and valid release revisions")
	}
	err := releaseTransaction(ctx, db, work, func(tx pgx.Tx) error {
		var err error
		result, err = releaseEpisode(ctx, tx, work, chapter, base, draftRevision, nil)
		return err
	})
	if err != nil {
		return EpisodeRelease{}, err
	}
	return result, nil
}

type episodeReleaseSource struct {
	URL       string
	FetchedAt time.Time
}

func releaseEpisode(ctx context.Context, tx pgx.Tx, work, chapter string, base, draftRevision int64, readingOverride *episodeReleaseSource) (EpisodeRelease, error) {
	var result EpisodeRelease
	head, err := scanEpisodeRelease(tx.QueryRow(ctx, `SELECT `+episodeReleaseColumns+`
FROM knowledge_episode_revisions WHERE work=$1 AND chapter=$2 ORDER BY revision DESC LIMIT 1`, work, chapter))
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}
	sameDraft := (head.DraftRevision == nil && draftRevision == 0) ||
		(head.DraftRevision != nil && *head.DraftRevision == draftRevision)
	if sameDraft && (head.Revision == base || head.Revision-1 == base) {
		return head, nil
	}
	if head.Revision != base {
		return result, fmt.Errorf("release revision changed: expected %d, current %d", base, head.Revision)
	}

	var body json.RawMessage
	var pinned *int64
	var reading *collectedReading
	href := head.Href
	next := base + 1
	if draftRevision > 0 {
		draft, err := readEpisodeDraft(ctx, tx, work, chapter)
		if err != nil {
			return result, err
		}
		if draft.Revision != draftRevision {
			return result, fmt.Errorf("draft revision changed: expected %d, current %d", draftRevision, draft.Revision)
		}
		publication, target, collected, err := prepareEpisode(ctx, tx, draft, next)
		if err != nil {
			return result, err
		}
		if readingOverride != nil && collected != nil {
			collected.SourceURL = readingOverride.URL
			collected.SourceFetchedAt = readingOverride.FetchedAt
		}
		href = target
		pinned = &draftRevision
		reading = collected
		if err := tx.QueryRow(ctx, `SELECT $1::jsonb`, publication).Scan(&body); err != nil {
			return result, err
		}
		if len(body) > 512<<10 {
			return result, errors.New("episode release exceeds the reader service's 512 KiB limit")
		}
	}

	result, err = scanEpisodeRelease(tx.QueryRow(ctx, `INSERT INTO knowledge_episode_revisions
(work,chapter,revision,draft_revision,href,publication,reading) VALUES ($1,$2,$3,$4,$5,$6,$7)
ON CONFLICT (work,chapter,revision) DO NOTHING
RETURNING `+episodeReleaseColumns, work, chapter, next, pinned, href, body, reading))
	if err != nil {
		return result, err
	}
	snapshot, err := activeContentSnapshot(ctx, tx, work)
	if errors.Is(err, errContentWorkWithdrawn) && pinned == nil {
		return result, nil
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}
	switch {
	case errors.Is(err, pgx.ErrNoRows), reading != nil, head.Reading != nil,
		pinned != nil && snapshot.Pages["chapter/"+chapter] == nil:
		snapshot, err = sourceContentSnapshot(ctx, tx, work)
		if err != nil {
			return result, err
		}
	case pinned == nil:
		delete(snapshot.Pages, "roleplay/"+chapter)
	default:
		snapshot.Pages["roleplay/"+chapter] = body
	}
	if pinned != nil && snapshot.Pages["chapter/"+chapter] == nil {
		return result, fmt.Errorf("chapter %q is missing from the reader snapshot", chapter)
	}
	_, err = writeContentSnapshot(ctx, tx, work, snapshot)
	return result, err
}
