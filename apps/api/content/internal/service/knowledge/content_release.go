package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"folio.local/apps/api/content/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type contentSnapshot struct {
	Pages    map[string]json.RawMessage
	Sitemap  json.RawMessage
	Position *int
}

var errContentWorkWithdrawn = errors.New("work is withdrawn")

// ReleaseContent replaces a work's public projections together, using one view of the approved source.
func ReleaseContent(ctx context.Context, db *pgxpool.Pool, slug string, withdraw bool) (int64, error) {
	if !worldSlug.MatchString(slug) {
		return 0, errors.New("expected a work slug")
	}
	var revision int64
	err := releaseTransaction(ctx, db, slug, func(tx pgx.Tx) error {
		var snapshot contentSnapshot
		if !withdraw {
			var err error
			snapshot, err = sourceContentSnapshot(ctx, tx, slug)
			if err != nil {
				return err
			}
		}
		var err error
		revision, err = writeContentSnapshot(ctx, tx, slug, snapshot)
		return err
	})
	if err != nil {
		return 0, err
	}
	return revision, nil
}

func releaseTransaction(ctx context.Context, db *pgxpool.Pool, work string, change func(pgx.Tx) error) error {
	return repeatableTransaction(ctx, db, func(tx pgx.Tx) error {
		if err := lockContentWork(ctx, tx, work); err != nil {
			return err
		}
		return change(tx)
	})
}

func lockContentWork(ctx context.Context, tx pgx.Tx, work string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 85211))`, work)
	return err
}

func repeatableTransaction(ctx context.Context, db *pgxpool.Pool, change func(pgx.Tx) error) error {
	var err error
	for range 3 {
		err = pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead}, change)
		var failure *pgconn.PgError
		if !errors.As(err, &failure) || failure.Code != "40001" {
			return err
		}
	}
	return err
}

func sourceContentSnapshot(ctx context.Context, tx pgx.Tx, slug string) (contentSnapshot, error) {
	var snapshot contentSnapshot
	bound, err := readEditorialWork(ctx, tx, slug)
	switch {
	case err == nil && bound.LegacyWorkID == nil:
		snapshot, err = newEditorialSnapshot(bound)
	case err == nil, errors.Is(err, pgx.ErrNoRows):
		snapshot, err = catalogueContentSnapshot(ctx, tx, slug)
	}
	if err != nil {
		return snapshot, err
	}
	err = overlayEpisodeReleases(ctx, tx, slug, &snapshot)
	return snapshot, err
}

func catalogueContentSnapshot(ctx context.Context, tx pgx.Tx, slug string) (contentSnapshot, error) {
	var snapshot contentSnapshot
	if err := tx.QueryRow(ctx, `SELECT h.position FROM published_worlds w LEFT JOIN home_world_slots h USING(work_id)
WHERE w.slug=$1`, slug).Scan(&snapshot.Position); err != nil {
		return snapshot, fmt.Errorf("find published work %q: %w", slug, err)
	}
	var err error
	snapshot.Pages, err = publicPages(ctx, tx, slug)
	if err != nil {
		return snapshot, err
	}
	if err := tx.QueryRow(ctx, catalog.SitemapEntries, slug).Scan(&snapshot.Sitemap); err != nil {
		return snapshot, err
	}
	return snapshot, nil
}

func overlayEpisodeReleases(ctx context.Context, tx pgx.Tx, slug string, snapshot *contentSnapshot) error {
	rows, err := tx.Query(ctx, `SELECT latest.chapter, (latest.publication->>'episode')::integer,
latest.href,CASE WHEN latest.publication->'regions' ? 'jp'
 THEN latest.publication || jsonb_build_object('jpPublishedAt',latest.released_at)
 ELSE latest.publication END,latest.reading,latest.released_at,m.slug IS NOT NULL FROM (
    SELECT DISTINCT ON (chapter) chapter, href, publication, reading, released_at FROM knowledge_episode_revisions
    WHERE work=$1 ORDER BY chapter,revision DESC
) latest
LEFT JOIN published_worlds w ON w.slug=$1
LEFT JOIN companion_published_members m ON (m.v,m.slug)=(w.version_id,latest.chapter)
    AND (latest.publication->>'episode')::integer=m.episode
WHERE latest.publication IS NOT NULL ORDER BY 2,1`, slug)
	if err != nil {
		return err
	}
	defer rows.Close()
	var additions []activeReading
	for rows.Next() {
		var reading activeReading
		var publication json.RawMessage
		var publicReading *collectedReading
		var catalogueMatch bool
		if err := rows.Scan(&reading.Chapter, &reading.Episode, &reading.Href, &publication,
			&publicReading, &reading.ReleasedAt, &catalogueMatch); err != nil {
			return err
		}
		if publicReading != nil {
			reading.Reading = *publicReading
			additions = append(additions, reading)
		}
		if publicReading != nil || catalogueMatch && snapshot.Pages["chapter/"+reading.Chapter] != nil {
			snapshot.Pages["roleplay/"+reading.Chapter] = publication
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return projectReadings(snapshot, additions)
}

func activeContentSnapshot(ctx context.Context, tx pgx.Tx, slug string) (contentSnapshot, error) {
	snapshot := contentSnapshot{Pages: make(map[string]json.RawMessage)}
	var published bool
	var home, discovery json.RawMessage
	err := tx.QueryRow(ctx, `SELECT published, home_position, home, discovery, sitemap
FROM knowledge_content_publications WHERE work=$1`, slug).Scan(&published, &snapshot.Position, &home, &discovery, &snapshot.Sitemap)
	if err != nil {
		return snapshot, err
	}
	if !published {
		return snapshot, fmt.Errorf("%s: %w", slug, errContentWorkWithdrawn)
	}
	if home != nil {
		snapshot.Pages["home"] = home
		snapshot.Pages["discovery"] = discovery
	}
	rows, err := tx.Query(ctx, `SELECT page, body FROM knowledge_content_pages WHERE work=$1`, slug)
	if err != nil {
		return snapshot, err
	}
	defer rows.Close()
	for rows.Next() {
		var page string
		var body json.RawMessage
		if err := rows.Scan(&page, &body); err != nil {
			return snapshot, err
		}
		snapshot.Pages[page] = body
	}
	return snapshot, rows.Err()
}

func writeContentSnapshot(ctx context.Context, tx pgx.Tx, slug string, snapshot contentSnapshot) (int64, error) {
	digest, err := checksum(snapshot)
	if err != nil {
		return 0, err
	}
	var revision int64
	err = tx.QueryRow(ctx, `
INSERT INTO knowledge_content_publications AS current
    (work,revision,digest,published,home_position,home,discovery,sitemap)
VALUES ($1,1,$2,$3,$4,$5,$6,$7)
ON CONFLICT(work) DO UPDATE SET
    revision=current.revision+1,digest=excluded.digest,published=excluded.published,
    home_position=excluded.home_position,home=excluded.home,discovery=excluded.discovery,sitemap=excluded.sitemap
WHERE current.digest<>excluded.digest
RETURNING revision`, slug, digest, snapshot.Sitemap != nil, snapshot.Position, snapshot.Pages["home"],
		snapshot.Pages["discovery"], snapshot.Sitemap).Scan(&revision)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		err = tx.QueryRow(ctx, `SELECT revision FROM knowledge_content_publications WHERE work=$1`, slug).Scan(&revision)
		return revision, err
	case err != nil:
		return 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM knowledge_content_pages WHERE work=$1`, slug); err != nil {
		return 0, err
	}
	if snapshot.Sitemap == nil {
		return revision, nil
	}
	_, err = tx.Exec(ctx, `INSERT INTO knowledge_content_pages(work,page,body)
SELECT $1,key,value FROM jsonb_each($2::jsonb) WHERE key NOT IN ('home', 'discovery')`, slug, snapshot.Pages)
	return revision, err
}
