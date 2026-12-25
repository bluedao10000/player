package readerquota

import (
	"errors"
	"strconv"
	"testing"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/testsupport"
	"github.com/jackc/pgx/v5"
)

func TestGuestLimits(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  int
	}{{"", 10}, {"invalid", 10}, {"-1", 10}, {"0", 0}, {"5", 5}} {
		t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", tc.value)
		if got := GuestTrialTurns(); got != tc.want {
			t.Fatalf("limit %q = %d, want %d", tc.value, got, tc.want)
		}
	}
}

func TestConcurrentGuestAdmission(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	t.Setenv("FOLIO_GUEST_AI_TRIAL_TURNS", "2")
	t.Setenv("FOLIO_GUEST_DAILY_TURNS_PER_IP", "3")
	t.Setenv("FOLIO_GUEST_AI_DAILY_BUDGET", "5")
	var readers [12]string
	for i := range readers {
		key := []byte(strconv.Itoa(i))
		if err := db.QueryRow(ctx, q.CreateGuest, key, key).Scan(&readers[i]); err != nil {
			t.Fatal(err)
		}
	}
	check := func(sameReader, sameIP bool, want int, limit error) {
		t.Helper()
		results := make(chan error, len(readers))
		for i, reader := range readers {
			ip := []byte(strconv.Itoa(i))
			if sameReader {
				reader = readers[0]
			}
			if sameIP {
				ip = []byte("shared")
			}
			go func() {
				results <- pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
					if _, err := tx.Exec(ctx, q.LockReader, reader); err != nil {
						return err
					}
					if err := CheckGuestTurn(ctx, tx, reader); err != nil {
						return err
					}
					return ReserveGuestTurn(ctx, tx, reader, ip, nil)
				})
			}()
		}
		accepted := 0
		for range readers {
			if err := <-results; err == nil {
				accepted++
			} else if !errors.Is(err, limit) && !errors.Is(err, ErrGuestExhausted) {
				t.Error(err)
			}
		}
		if accepted != want {
			t.Fatalf("accepted %d; want %d", accepted, want)
		}
	}
	check(true, true, 2, ErrGuestExhausted)
	check(false, true, 1, ErrGuestIP)
	check(false, false, 2, ErrGuestBudget)
}
