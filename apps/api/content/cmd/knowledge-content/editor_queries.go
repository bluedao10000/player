package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"time"

	q "folio.local/apps/api/content/internal/repository/queries/knowledge"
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
		err := db.QueryRow(ctx, q.ListEpisodeDrafts, work).Scan(&result)
		return result, err
	}
	if len(args) < 2 || len(args) > 3 {
		return nil, errors.New(editorUsage)
	}
	if len(args) == 3 {
		chapter = args[2]
	}
	err := db.QueryRow(ctx, q.ListEpisodeRevisions, work, chapter).Scan(&result)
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
	err := db.QueryRow(ctx, q.ListEditorialChanges, *after, sinceTime, *work, *source, *externalID, *limit).Scan(&result)
	return result, err
}
