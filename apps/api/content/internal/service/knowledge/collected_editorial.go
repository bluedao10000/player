package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	q "folio.local/apps/api/content/internal/repository/queries/knowledge"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type EditorialWork struct {
	Work            string    `json:"work"`
	ID              string    `json:"id"`
	LegacyWorkID    *string   `json:"legacyWorkId,omitempty"`
	ExternalWorkID  string    `json:"externalWorkId"`
	Source          string    `json:"source"`
	Title           string    `json:"title"`
	SourceURL       string    `json:"sourceUrl"`
	SourceFetchedAt time.Time `json:"sourceFetchedAt"`
}

type EpisodeReading struct {
	Introduction string   `json:"introduction"`
	Paragraphs   []string `json:"paragraphs"`
}

type collectedReading struct {
	EpisodeReading
	SourceURL       string    `json:"sourceUrl"`
	SourceFetchedAt time.Time `json:"sourceFetchedAt"`
}

func scanEditorialWork(row pgx.Row) (EditorialWork, error) {
	var work EditorialWork
	err := row.Scan(&work.Work, &work.ID, &work.LegacyWorkID, &work.ExternalWorkID, &work.Source,
		&work.Title, &work.SourceURL, &work.SourceFetchedAt)
	return work, err
}

func readEditorialWork(ctx context.Context, db rowQuerier, work string) (EditorialWork, error) {
	return scanEditorialWork(db.QueryRow(ctx, q.ReadEditorialWork, work))
}

// BindEditorialWork reserves a public key for one collected Bangumi subject.
// Both configured collection sources use the same subject namespace.
func BindEditorialWork(ctx context.Context, db *pgxpool.Pool, work, source, externalID, editorTitle string) (EditorialWork, error) {
	var result EditorialWork
	id, err := strconv.ParseInt(externalID, 10, 64)
	if !worldSlug.MatchString(work) || (source != "bangumi" && source != "bangumi-data") ||
		err != nil || id < 1 || strconv.FormatInt(id, 10) != externalID {
		return result, errors.New("expected a work slug, bangumi or bangumi-data, and a positive Bangumi subject ID")
	}
	err = releaseTransaction(ctx, db, work, func(tx pgx.Tx) error {
		var err error
		result, err = bindEditorialWork(ctx, tx, work, source, externalID, editorTitle, false)
		return err
	})
	return result, err
}

var (
	errEditorialBindingConflict = errors.New("editorial binding conflict")
	errEditorialSourceMissing   = errors.New("editorial source missing")
)

func bindEditorialWork(ctx context.Context, tx pgx.Tx, work, source, externalID, editorTitle string, allowUnboundLegacy bool) (EditorialWork, error) {
	var result EditorialWork
	bound, err := readEditorialWork(ctx, tx, work)
	if err == nil {
		if bound.ExternalWorkID != externalID {
			return result, fmt.Errorf("%w: work %q is already bound to subject %s", errEditorialBindingConflict, work, bound.ExternalWorkID)
		}
		return bound, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}

	var named bool
	if err := tx.QueryRow(ctx, q.FindEditorialSource,
		externalID, source, strings.TrimSpace(editorTitle)).Scan(&bound.Title, &bound.Source, &bound.SourceURL, &bound.SourceFetchedAt, &named); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return result, fmt.Errorf("%w: collect a named work record for this subject, or supply a verified title for an existing collection record", errEditorialSourceMissing)
		}
		return result, err
	}
	if !validCollectedURL(bound.SourceURL) {
		return result, errors.New("collected work record has no HTTPS source URL")
	}

	var canonicalSlugs []string
	if err := tx.QueryRow(ctx, q.FindCanonicalSlugs, externalID).Scan(&canonicalSlugs); err != nil {
		return result, err
	}
	if len(canonicalSlugs) > 1 || len(canonicalSlugs) == 1 && canonicalSlugs[0] != work {
		return result, fmt.Errorf("%w: subject %s is already mapped to existing work %s", errEditorialBindingConflict, externalID, strings.Join(canonicalSlugs, ", "))
	}
	err = tx.QueryRow(ctx, q.WorldIDBySlug, work).Scan(&bound.LegacyWorkID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}
	if bound.LegacyWorkID != nil && len(canonicalSlugs) == 0 {
		if !allowUnboundLegacy {
			return result, fmt.Errorf("work %q belongs to a different catalogue identity", work)
		}
		var active, contradictory bool
		err := tx.QueryRow(ctx, q.CheckLegacyBinding, bound.LegacyWorkID, externalID).Scan(&active, &contradictory)
		if err != nil {
			return result, err
		}
		if !active || contradictory {
			return result, fmt.Errorf("%w: work %q belongs to a different catalogue identity", errEditorialBindingConflict, work)
		}
		if !named {
			return result, errEditorialSourceMissing
		}
	}
	if bound.LegacyWorkID == nil {
		var taken bool
		if err := tx.QueryRow(ctx, q.HasContentPublication, work).Scan(&taken); err != nil {
			return result, err
		}
		if taken {
			return result, fmt.Errorf("%w: work %q is already reserved by a content publication", errEditorialBindingConflict, work)
		}
	}
	result, err = scanEditorialWork(tx.QueryRow(ctx, q.InsertEditorialWork,
		work, bound.LegacyWorkID, externalID, bound.Source, bound.Title, bound.SourceURL, bound.SourceFetchedAt))
	if errors.Is(err, pgx.ErrNoRows) {
		return result, fmt.Errorf("%w: subject %s is already bound to a work", errEditorialBindingConflict, externalID)
	}
	return result, err
}

func validCollectedURL(raw string) bool {
	target, err := url.Parse(raw)
	return err == nil && target.Scheme == "https" && target.Hostname() != "" && target.User == nil
}

func resolveEpisodeReading(ctx context.Context, db rowQuerier, draft EpisodeDraft) (string, string, *collectedReading, error) {
	work, chapter, episode := draft.Work, draft.Chapter, draft.Body.Episode
	href, title, err := episodeSource(ctx, db, work, chapter, episode)
	if err == nil {
		if draft.Body.Reading != nil {
			return "", "", nil, errors.New("reading is only for a collected chapter without existing catalogue copy")
		}
		return href, title, nil, nil
	}
	if !errors.Is(err, errEpisodeSourceMissing) {
		return "", "", nil, err
	}
	bound, err := readEditorialWork(ctx, db, work)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", nil, fmt.Errorf("%s/%s has no published chapter; bind its collected work before preparing this draft", work, chapter)
	}
	if err != nil {
		return "", "", nil, err
	}
	if chapter != "episode-"+strconv.Itoa(episode) {
		return "", "", nil, fmt.Errorf("use chapter slug episode-%d for the collected episode", episode)
	}
	if draft.Body.Reading == nil || !nonblank(draft.Body.Reading.Introduction) ||
		len(draft.Body.Reading.Paragraphs) == 0 || !nonblank(draft.Body.Reading.Paragraphs...) {
		return "", "", nil, errors.New("provide a reading introduction and at least one paragraph for the collected episode")
	}

	var collision bool
	err = db.QueryRow(ctx, q.HasCatalogueEpisode, work, episode, chapter).Scan(&collision)
	if err != nil {
		return "", "", nil, err
	}
	if collision {
		return "", "", nil, fmt.Errorf("episode %d is already represented by a catalogue chapter", episode)
	}
	reading := &collectedReading{EpisodeReading: *draft.Body.Reading}
	err = db.QueryRow(ctx, q.FindEpisodeEvidence, bound.ExternalWorkID, episode).
		Scan(&reading.SourceURL, &reading.SourceFetchedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", nil, fmt.Errorf("collect episode or schedule data for subject %s episode %d before releasing it", bound.ExternalWorkID, episode)
	}
	if err != nil {
		return "", "", nil, err
	}
	if !validCollectedURL(reading.SourceURL) {
		return "", "", nil, errors.New("collected episode has no HTTPS source URL")
	}
	return "/work/" + work + "/chapter/" + chapter, bound.Title, reading, nil
}

func newEditorialSnapshot(work EditorialWork) (contentSnapshot, error) {
	card := map[string]any{
		"work_id": work.ID, "slug": work.Work, "title": work.Title, "href": "/work/" + work.Work,
		"format": "series", "origin": "external", "revision": 1, "hero_asset_key": nil,
		"edition_label": "", "intro": "", "cast_title": "",
	}
	empty := []json.RawMessage{}
	world, err := json.Marshal(map[string]any{
		"work": card, "chapters": empty, "characters": empty, "scenes": empty, "storylines": empty,
		"completed_scope": nil, "reader_intro": nil,
	})
	if err != nil {
		return contentSnapshot{}, err
	}
	sitemap, err := json.Marshal(map[string]any{"items": []map[string]any{{"href": card["href"], "lastmod": nil}}})
	return contentSnapshot{Pages: map[string]json.RawMessage{"world": world}, Sitemap: sitemap}, err
}

type readingChapter struct {
	Slug    string `json:"slug"`
	Episode int    `json:"episode"`
	Title   string `json:"title"`
	Label   string `json:"label"`
	Href    string `json:"href"`
	Intro   string `json:"intro"`
	State   string `json:"read_state"`
}

type readBlock struct {
	Key     string   `json:"key"`
	Text    string   `json:"text"`
	Anchors []string `json:"anchors"`
}

type activeReading struct {
	Chapter    string
	Episode    int
	Href       string
	Reading    collectedReading
	ReleasedAt time.Time
}

func projectReadings(snapshot *contentSnapshot, additions []activeReading) error {
	if len(additions) == 0 {
		return nil
	}
	var world map[string]json.RawMessage
	if err := json.Unmarshal(snapshot.Pages["world"], &world); err != nil {
		return err
	}
	var chapters []json.RawMessage
	if raw := world["chapters"]; len(raw) > 0 {
		if err := json.Unmarshal(raw, &chapters); err != nil {
			return err
		}
	}
	type chapterIdentity struct {
		Slug    string `json:"slug"`
		Episode int    `json:"episode"`
	}
	byNumber := make(map[int]json.RawMessage, len(chapters)+len(additions))
	for _, chapter := range chapters {
		var identity chapterIdentity
		if err := json.Unmarshal(chapter, &identity); err != nil {
			return err
		}
		if identity.Episode > 0 {
			byNumber[identity.Episode] = chapter
		}
	}
	var sitemap struct {
		Items []json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(snapshot.Sitemap, &sitemap); err != nil {
		return err
	}
	newCards := make([]json.RawMessage, 0, len(additions))
	for _, item := range additions {
		if snapshot.Pages["chapter/"+item.Chapter] != nil || byNumber[item.Episode] != nil {
			return fmt.Errorf("collected episode %d conflicts with an existing catalogue chapter", item.Episode)
		}
		label := fmt.Sprintf("第 %d 集", item.Episode)
		card, err := json.Marshal(readingChapter{Slug: item.Chapter, Episode: item.Episode, Title: label, Label: label,
			Href: item.Href, Intro: item.Reading.Introduction, State: "readable"})
		if err != nil {
			return err
		}
		byNumber[item.Episode] = card
		newCards = append(newCards, card)
		entry, err := json.Marshal(map[string]any{"href": item.Href, "lastmod": item.ReleasedAt})
		if err != nil {
			return err
		}
		sitemap.Items = append(sitemap.Items, entry)
	}
	for _, item := range additions {
		blocks := make([]readBlock, 0, len(item.Reading.Paragraphs))
		for i, paragraph := range item.Reading.Paragraphs {
			key := fmt.Sprintf("paragraph-%d", i+1)
			blocks = append(blocks, readBlock{Key: key, Text: paragraph, Anchors: []string{key}})
		}
		projection, err := json.Marshal(map[string]any{
			"work": world["work"], "chapter": byNumber[item.Episode], "content_kind": "editorial_guide",
			"blocks": blocks, "reader_passages": blocks, "scenes": []json.RawMessage{},
			"accepted_art": nil, "research": nil, "next_chapter": byNumber[item.Episode+1],
			"attribution": []map[string]string{{"uri": item.Reading.SourceURL, "locator": fmt.Sprintf("episode %d", item.Episode)}},
		})
		if err != nil {
			return err
		}
		snapshot.Pages["chapter/"+item.Chapter] = projection
	}

	var err error
	world["chapters"], err = json.Marshal(slices.Concat(chapters, newCards))
	if err != nil {
		return err
	}
	snapshot.Pages["world"], err = json.Marshal(world)
	if err != nil {
		return err
	}
	snapshot.Sitemap, err = json.Marshal(sitemap)
	if err != nil {
		return err
	}
	if raw := snapshot.Pages["discovery"]; len(raw) > 0 {
		var discovery map[string]json.RawMessage
		if err := json.Unmarshal(raw, &discovery); err != nil {
			return err
		}
		discovery["chapters"] = world["chapters"]
		snapshot.Pages["discovery"], err = json.Marshal(discovery)
	}
	return err
}
