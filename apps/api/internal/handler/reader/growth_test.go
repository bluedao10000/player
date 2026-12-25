package reader

import (
	"context"
	"crypto/rand"
	"fmt"
	"testing"

	"folio.local/apps/api/internal/testsupport"
	fixtures "folio.local/apps/api/internal/testsupport/fixtures"
)

func eventID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func TestAnalyticsPurchases(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, fixtures.SeedGrowthPurchases); err != nil {
		t.Fatal(err)
	}
	var n int
	var amount float64
	if err := db.QueryRow(ctx, fixtures.GrowthPurchaseTotals).Scan(&n, &amount); err != nil {
		t.Fatal(err)
	}
	if n != 2 || amount != 22.2 {
		t.Fatalf("count %d total %v", n, amount)
	}
}
