package reader

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	model "folio.local/apps/api/global/internal/model/reader"
	queries "folio.local/apps/api/global/internal/repository/queries/reader"
	library "folio.local/apps/api/global/internal/repository/reader"
)

var ErrShelfFull = errors.New("reader shelf is full")

func SaveBookmark(ctx context.Context, tx pgx.Tx, id string, e model.Entry) error {
	if !Global(ctx) {
		return library.SaveBookmark(ctx, tx, id, e)
	}
	if _, err := tx.Exec(ctx, queries.LockReader, id); err != nil {
		return err
	}
	if err := SetPayPalSandbox(ctx, tx); err != nil {
		return err
	}
	return saveGlobalBookmark(ctx, tx, id, e)
}

func saveGlobalBookmark(ctx context.Context, tx pgx.Tx, id string, e model.Entry) error {
	tag, err := tx.Exec(ctx, queries.SaveGlobalBookmark, id, e.Href, e.Title, e.Work, min(e.RecordedAt, time.Now().UnixMilli()), GlobalChain(ctx))
	if err != nil || tag.RowsAffected() > 0 {
		return err
	}
	var exists bool
	if err := tx.QueryRow(ctx, queries.HasBookmark, id, e.Href).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrShelfFull
	}
	return nil
}

func ImportLibrary(ctx context.Context, db *pgxpool.Pool, id, choice string, bookmarks, positions []model.Entry) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		global := Global(ctx)
		if global {
			if _, err := tx.Exec(ctx, queries.LockReader, id); err != nil {
				return err
			}
		}
		// The first completed decision wins, including a simultaneous skip on another device.
		tag, err := tx.Exec(ctx, queries.ChooseImport, id, choice)
		if err != nil || tag.RowsAffected() == 0 || choice == "skip" {
			return err
		}
		if global {
			if err := SetPayPalSandbox(ctx, tx); err != nil {
				return err
			}
		}
		for _, e := range bookmarks {
			var err error
			if global {
				err = saveGlobalBookmark(ctx, tx, id, e)
				if errors.Is(err, ErrShelfFull) {
					break
				}
			} else {
				err = library.SaveBookmark(ctx, tx, id, e)
			}
			if err != nil {
				return err
			}
		}
		for _, e := range positions {
			if err := library.SavePosition(ctx, tx, id, e); err != nil {
				return err
			}
		}
		return nil
	})
}
