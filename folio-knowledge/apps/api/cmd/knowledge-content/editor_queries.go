package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func editorialList(ctx context.Context, db *pgxpool.Pool, args []string) (json.RawMessage, error) {
	var work, chapter string
	if len(args) > 1 {
		work = args[1]
	}
	var result json.RawMessage
	if args[0] == "drafts" {
		if len(args) > 2 {
			return nil, errors.New(editorUsage)
		}
		err := db.QueryRow(ctx, `SELECT coalesce(jsonb_agg(jsonb_build_object(
 'work',d.work,'chapter',d.chapter,'episode',d.body->'episode',
 'revision',d.revision,'updatedAt',d.updated_at,
 'lastRelease',r.revision,'published',coalesce(r.live,false)
) ORDER BY d.updated_at DESC,d.work,d.chapter), '[]')
FROM knowledge_episode_drafts d
LEFT JOIN LATERAL (
 SELECT revision,publication IS NOT NULL AS live FROM knowledge_episode_revisions r
 WHERE (r.work,r.chapter)=(d.work,d.chapter) ORDER BY revision DESC LIMIT 1
) r ON true
WHERE $1='' OR d.work=$1`, work).Scan(&result)
		return result, err
	}
	if len(args) < 2 || len(args) > 3 {
		return nil, errors.New(editorUsage)
	}
	if len(args) == 3 {
		chapter = args[2]
	}
	err := db.QueryRow(ctx, `SELECT coalesce(jsonb_agg(jsonb_build_object(
 'work',work,'chapter',chapter,'revision',revision,'draftRevision',draft_revision,
 'href',href,'releasedAt',released_at,'published',publication IS NOT NULL,
 'episode',publication->'episode','predictions',publication#>'{editorial,predictions}'
) ORDER BY released_at DESC,chapter,revision DESC), '[]')
FROM knowledge_episode_revisions WHERE work=$1 AND ($2='' OR chapter=$2)`, work, chapter).Scan(&result)
	return result, err
}

func editorialChanges(ctx context.Context, db *pgxpool.Pool, args []string) (json.RawMessage, error) {
	flags := flag.NewFlagSet("changes", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	after := flags.Int64("after", 0, "last seen change ID")
	since := flags.String("since", "", "RFC3339 timestamp")
	work := flags.String("work", "", "Folio work slug")
	source := flags.String("source", "", "collection source")
	externalID := flags.String("external-work-id", "", "work identifier from the collection source")
	limit := flags.Int("limit", 100, "maximum number of returned changes")
	if err := flags.Parse(args); err != nil {
		return nil, err
	}
	if flags.NArg() != 0 || *after < 0 || *limit < 1 || *limit > 500 {
		return nil, errors.New(editorUsage)
	}
	var sinceTime *time.Time
	if *since != "" {
		parsed, err := time.Parse(time.RFC3339, *since)
		if err != nil {
			return nil, err
		}
		sinceTime = &parsed
	}
	var result json.RawMessage
	err := db.QueryRow(ctx, `WITH changes AS (
 SELECT c.*, coalesce(w.slug, editorial.work) AS work FROM anime_follow_changes c
 LEFT JOIN work_worlds w ON w.work_id=c.work_id
 LEFT JOIN knowledge_editorial_works editorial ON editorial.external_work_id=c.external_work_id
    AND c.source IN ('bangumi','bangumi-data')
 WHERE c.id>$1 AND ($2::timestamptz IS NULL OR c.fetched_at >= $2)
   AND ($3='' OR coalesce(w.slug, editorial.work)=$3) AND ($4='' OR c.source=$4) AND ($5='' OR c.external_work_id=$5)
 ORDER BY c.id LIMIT $6
), items AS (
 SELECT c.*, coalesce(k.canonical_title, editorial.title, nullif(b.payload->>'title_zh',''), b.payload->>'title',
     CASE WHEN c.kind='work' THEN coalesce(nullif(c.payload->>'title_zh',''),c.payload->>'title') END) AS title
 FROM changes c LEFT JOIN works k ON k.id=c.work_id
 LEFT JOIN knowledge_editorial_works editorial ON editorial.work=c.work
 LEFT JOIN LATERAL (
  SELECT r.payload FROM anime_follow_records r
  WHERE c.source IN ('bangumi','bangumi-data') AND r.source='bangumi'
    AND r.scope='calendar' AND r.kind='work' AND r.external_work_id=c.external_work_id
  ORDER BY r.fetched_at DESC,r.record_key LIMIT 1
 ) b ON true
)
SELECT jsonb_build_object(
 'items', (SELECT coalesce(jsonb_agg(to_jsonb(items) ORDER BY id),'[]') FROM items),
 'nextAfter', (SELECT coalesce(max(id),$1) FROM items),
 'sources', (SELECT coalesce(jsonb_agg(jsonb_build_object(
  'source',source,'scope',scope,'last_attempt_at',last_attempt_at,'last_success_at',last_success_at,'error',error
 ) ORDER BY source,scope),'[]') FROM anime_follow_source_status WHERE $4='' OR source=$4)
)`, *after, sinceTime, *work, *source, *externalID, *limit).Scan(&result)
	return result, err
}
