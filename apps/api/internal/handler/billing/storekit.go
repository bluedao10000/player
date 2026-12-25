package billing

import (
	"errors"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	domain "folio.local/apps/api/internal/service/billing"
)

func storeReply(c *gin.Context, err error) {
	if err == nil {
		c.Status(204)
		return
	}
	if errors.Is(err, domain.ErrConflict) || errors.Is(err, pgx.ErrNoRows) {
		c.JSON(409, gin.H{"error": "这笔购买和当前账户或商品对不上。"})
		return
	}
	fail(c, err)
}
func StoreReceipt(db *pgxpool.Pool) gin.HandlerFunc {
	return func(c *gin.Context) {
		var in struct{ SignedTransaction string }
		var t domain.StoreTransaction
		if c.ShouldBindJSON(&in) != nil || domain.VerifyStoreJWS(in.SignedTransaction, &t, &t.SignedDate) != nil {
			c.JSON(400, gin.H{"error": "App Store 购买记录暂时没法核验，请稍后重试。"})
			return
		}
		storeReply(c, domain.RecordStore(c.Request.Context(), db, t, c.GetString("reader"), false))
	}
}
func StoreNotifications(db *pgxpool.Pool) gin.HandlerFunc {
	return func(c *gin.Context) {
		var in struct{ SignedPayload string }
		var n domain.StoreNotification
		if c.ShouldBindJSON(&in) != nil || domain.VerifyStoreJWS(in.SignedPayload, &n, &n.SignedDate) != nil || !domain.AllowedStore(n.Data.BundleID, n.Data.Environment) || (n.Data.Environment == "Production" && n.Data.AppAppleID != 1496915312) {
			c.Status(400)
			return
		}
		switch n.NotificationType {
		case "REFUND", "REVOKE", "REFUND_REVERSED", "ONE_TIME_CHARGE", "SUBSCRIBED", "DID_RENEW", "DID_CHANGE_RENEWAL_PREF", "EXPIRED":
		default:
			c.Status(204)
			return
		}
		var t domain.StoreTransaction
		if domain.VerifyStoreJWS(n.Data.SignedTransactionInfo, &t, &t.SignedDate) != nil || t.BundleID != n.Data.BundleID || t.Environment != n.Data.Environment {
			c.Status(400)
			return
		}
		if !domain.IsStorePlan(t.ProductID) {
			c.Status(204)
			return
		}
		if (n.NotificationType == "REFUND" || n.NotificationType == "REVOKE") && t.RevocationDate == 0 {
			c.Status(400)
			return
		}
		reverse := n.NotificationType == "REFUND_REVERSED"
		if reverse && t.RevocationDate != 0 {
			c.Status(400)
			return
		}
		if reverse || n.NotificationType == "REFUND" || n.NotificationType == "REVOKE" {
			t.SignedDate = n.SignedDate
		}
		ctx := c.Request.Context()
		owner, err := domain.StoreNotificationOwner(ctx, db, t)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				c.Status(503) // Apple can retry after the initial receipt binds the subscription.
				return
			}
			fail(c, err)
			return
		}
		storeReply(c, domain.RecordStore(ctx, db, t, owner, reverse))
	}
}
