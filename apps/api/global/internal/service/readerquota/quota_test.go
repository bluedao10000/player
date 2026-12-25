package readerquota_test

import (
	"context"
	"errors"
	"testing"

	"folio.local/apps/api/global/internal/service/readerquota"
	"folio.local/apps/api/global/internal/testsupport"
	"folio.local/apps/api/global/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

func TestConcurrentReaderQuota(t *testing.T) {
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")
	db := testsupport.Database(t)
	ctx := context.Background()
	for _, tc := range []struct {
		plan    string
		limit   int
		expired bool
	}{
		{"free", 20, false}, {"plus", 100, false}, {"pro", 500, false}, {"pro", 20, true},
	} {
		var id string
		err := db.QueryRow(ctx, fixtures.CreateQuotaReader, tc.plan, tc.expired).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}
		_, err = db.Exec(ctx, fixtures.SeedQuotaDays, id, tc.limit-5)
		if err != nil {
			t.Fatal(err)
		}
		results := make(chan error, 10)
		for range 10 {
			go func() {
				results <- pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
					return readerquota.Reserve(ctx, tx, id)
				})
			}()
		}
		accepted := 0
		for range 10 {
			err := <-results
			if err == nil {
				accepted++
			} else if !errors.Is(err, readerquota.ErrExhausted) {
				t.Fatal(err)
			}
		}
		if accepted != 5 {
			t.Fatalf("%s expired=%t accepted %d of 10", tc.plan, tc.expired, accepted)
		}
	}
}
