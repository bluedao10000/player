// Package membership owns Global entitlement and credit issuance.
package membership

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	billing "folio.local/apps/api/global/internal/repository/queries/billing"
	reader "folio.local/apps/api/global/internal/repository/queries/reader"
)

// GrantTestOrder applies only to an order whose immutable snapshot enables test
// entitlements. Run it in the same transaction that records verified evidence.
func GrantTestOrder(ctx context.Context, tx pgx.Tx, order string) error {
	var id string
	var credits *int64
	if err := tx.QueryRow(ctx, billing.TestEntitlementReader, order).Scan(&id, &credits); err != nil {
		return err
	}
	if credits == nil {
		return nil
	}
	if _, err := tx.Exec(ctx, reader.LockReader, id); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, billing.TestEntitlementGrant, order, id, *credits)
	return err
}

type Summary struct {
	Tier    string     `json:"tier"`
	EndsAt  *time.Time `json:"ends_at"`
	Credits string     `json:"credits"`
}

func TestSummary(ctx context.Context, db *pgxpool.Pool, id string) (Summary, error) {
	var info Summary
	err := db.QueryRow(ctx, billing.TestMembershipSummary, id).Scan(&info.Tier, &info.EndsAt, &info.Credits)
	return info, err
}
