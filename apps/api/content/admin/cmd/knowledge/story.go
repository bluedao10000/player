package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/user"
	"strconv"

	"folio.local/apps/api/content/internal/service/story"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func storyCommand(ctx context.Context, db *pgxpool.Pool, args []string) error {
	if args[0] == "story-sources" {
		if len(args) != 3 {
			return errors.New("usage: knowledge story-sources WORK CHAPTER")
		}
		return pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
			sources, err := story.Sources(ctx, tx, args[1], args[2])
			if err != nil {
				return err
			}
			return json.NewEncoder(os.Stdout).Encode(sources)
		})
	}
	operator, err := user.Current()
	if err != nil {
		return err
	}
	if args[0] == "story-propose" {
		if len(args) != 1 {
			return errors.New("usage: knowledge story-propose < candidate.json")
		}
		const maxCandidateBytes = 64 << 10
		data, err := io.ReadAll(io.LimitReader(os.Stdin, maxCandidateBytes+1))
		if err != nil {
			return err
		}
		if len(data) > maxCandidateBytes {
			return errors.New("candidate exceeds 64 KiB")
		}
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		var a story.Assertion
		if err = decoder.Decode(&a); err != nil {
			return err
		}
		if err = decoder.Decode(new(any)); err != io.EOF {
			return errors.New("expected a single candidate")
		}
		id, err := story.Propose(ctx, db, a, operator.Username)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(os.Stdout, id)
		return err
	}
	if (args[0] == "story-publish" && len(args) != 2) || (args[0] != "story-publish" && len(args) != 3) {
		return errors.New("usage: knowledge story-verify|story-reject ID 'review reason', or knowledge story-publish ID")
	}
	id, err := strconv.ParseInt(args[1], 10, 64)
	if err != nil {
		return err
	}
	switch args[0] {
	case "story-verify":
		return story.Verify(ctx, db, id, operator.Username, args[2])
	case "story-reject":
		return story.Reject(ctx, db, id, operator.Username, args[2])
	default:
		return story.Publish(ctx, db, id, operator.Username)
	}
}
