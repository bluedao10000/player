package billing

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/base64"
	"fmt"
	"math/big"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	billingquery "folio.local/apps/api/internal/repository/queries/billing"
	"folio.local/apps/api/internal/testsupport"
	sqltest "folio.local/apps/api/internal/testsupport/fixtures"
)

func TestAppStoreSigningChain(t *testing.T) {
	old := appleRoot
	t.Cleanup(func() { appleRoot = old })
	makeCert := func(n int64, parent *x509.Certificate, issuer *ecdsa.PrivateKey, oid asn1.ObjectIdentifier) (*x509.Certificate, *ecdsa.PrivateKey) {
		k, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if e != nil {
			t.Fatal(e)
		}
		c := &x509.Certificate{SerialNumber: big.NewInt(n), Subject: pkix.Name{CommonName: fmt.Sprint(n)}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), BasicConstraintsValid: true, IsCA: n < 3, KeyUsage: x509.KeyUsageDigitalSignature}
		if c.IsCA {
			c.KeyUsage |= x509.KeyUsageCertSign
		}
		if oid != nil {
			c.ExtraExtensions = []pkix.Extension{{Id: oid, Value: []byte{5, 0}}}
		}
		if parent == nil {
			parent = c
			issuer = k
		}
		der, e := x509.CreateCertificate(rand.Reader, c, parent, &k.PublicKey, issuer)
		if e != nil {
			t.Fatal(e)
		}
		cert, e := x509.ParseCertificate(der)
		if e != nil {
			t.Fatal(e)
		}
		return cert, k
	}
	root, rk := makeCert(1, nil, nil, nil)
	inter, ik := makeCert(2, root, rk, asn1.ObjectIdentifier{1, 2, 840, 113635, 100, 6, 2, 1})
	check := func(marker asn1.ObjectIdentifier, want bool) {
		cert, key := makeCert(3, inter, ik, marker)
		tok := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"signedDate": time.Now().UnixMilli(), "productId": storeBundle + ".plus.30days"})
		tok.Header["x5c"] = []string{base64.StdEncoding.EncodeToString(cert.Raw), base64.StdEncoding.EncodeToString(inter.Raw), base64.StdEncoding.EncodeToString(root.Raw)}
		signed, _ := tok.SignedString(key)
		var tx StoreTransaction
		err := VerifyStoreJWS(signed, &tx, &tx.SignedDate)
		if (err == nil) != want {
			t.Fatal("chain verification", err)
		}
	}
	marker := asn1.ObjectIdentifier{1, 2, 840, 113635, 100, 6, 11, 1}
	check(marker, false)
	appleRoot = root.Raw
	check(nil, false)
	check(marker, true)
}

func TestStoreReceiptPeriods(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	var owner string
	e := db.QueryRow(ctx, sqltest.CreateStoreReader).Scan(&owner)
	if e != nil {
		t.Fatal(e)
	}
	t.Setenv("STOREKIT_ENVIRONMENT", "Production")
	now := time.Now().Add(-time.Hour)
	receipt := StoreTransaction{TransactionID: "123450", BundleID: storeBundle, ProductID: storeBundle + ".plus.30days", Type: "Non-Renewing Subscription", AppAccountToken: owner, Quantity: 1, Price: 20000, Currency: "CNY", SignedDate: now.UnixMilli(), PurchaseDate: now.UnixMilli(), Environment: "Sandbox"}
	if RecordStore(ctx, db, receipt, owner, false) == nil {
		t.Fatal("sandbox credited production")
	}
	receipt.Environment = "Production"
	if RecordStore(ctx, db, receipt, "00000000-0000-0000-0000-000000000000", false) == nil {
		t.Fatal("credited another reader")
	}
	apply := func() {
		t.Helper()
		if e := RecordStore(ctx, db, receipt, owner, false); e != nil {
			t.Fatal(e)
		}
	}
	verify := func(plan string, n int) {
		t.Helper()
		var got string
		var credits int
		if e := db.QueryRow(ctx, sqltest.ReadPlanCredits, owner).Scan(&got, &credits); e != nil || got != plan || credits != n {
			t.Fatal(got, credits, e)
		}
	}
	apply()
	apply()
	verify("plus", 2000)
	var count int
	var hours float64
	if e := db.QueryRow(ctx, sqltest.PurchasePeriods).Scan(&count, &hours); e != nil || count != 1 || hours != 720 {
		t.Fatal(count, hours, e)
	}
	// A later ordinary restore does not override or suppress a refund.
	receipt.SignedDate = now.Add(10 * time.Minute).UnixMilli()
	apply()
	receipt.RevocationDate = now.Add(time.Minute).UnixMilli()
	receipt.SignedDate = receipt.RevocationDate
	apply()
	verify("free", 100)
	receipt.RevocationDate = 0
	receipt.SignedDate = now.UnixMilli()
	apply()
	verify("free", 100)
	receipt.SignedDate = now.Add(2 * time.Minute).UnixMilli()
	if e := RecordStore(ctx, db, receipt, owner, true); e != nil {
		t.Fatal(e)
	}
	verify("plus", 2000)
	for _, id := range []string{"123451", "123452"} {
		receipt.TransactionID = id
		apply()
	}
	var overlapping bool
	if e := db.QueryRow(ctx, sqltest.HasOverlappingPeriods).Scan(&overlapping); e != nil || overlapping {
		t.Fatal("overlapping membership periods", e)
	}
}

func TestSandboxProductsApplyPlanCredits(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	t.Setenv("STOREKIT_ENVIRONMENT", "Sandbox")
	for _, plan := range []struct {
		name, transaction string
		credits           int
	}{{"plus", "123460", 2000}, {"pro", "123461", 10000}} {
		t.Run(plan.name, func(t *testing.T) {
			var reader string
			if err := db.QueryRow(ctx, sqltest.CreateStoreReader).Scan(&reader); err != nil {
				t.Fatal(err)
			}
			now := time.Now().UnixMilli()
			receipt := StoreTransaction{
				TransactionID: plan.transaction, OriginalTransactionID: plan.transaction,
				BundleID: storeBundle, ProductID: subscriptionProductPrefix + plan.name + ".monthly",
				Type: "Auto-Renewable Subscription", AppAccountToken: reader, Environment: "Sandbox",
				Quantity: 1, PurchaseDate: now, ExpiresDate: now + 120000, SignedDate: now,
			}
			if err := RecordStore(ctx, db, receipt, reader, false); err != nil {
				t.Fatal(err)
			}
			var got string
			var credits int
			if err := db.QueryRow(ctx, sqltest.ReadPlanCredits, reader).Scan(&got, &credits); err != nil ||
				got != plan.name || credits != plan.credits {
				t.Fatalf("got %s with %d credits (%v)", got, credits, err)
			}
		})
	}
}

func TestStoreSubscriptionRenewalAndUpgrade(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	t.Setenv("STOREKIT_ENVIRONMENT", "Sandbox")
	var owner, stranger string
	for _, id := range []*string{&owner, &stranger} {
		if err := db.QueryRow(ctx, sqltest.CreateStoreReader).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	first := StoreTransaction{TransactionID: "6001", OriginalTransactionID: "6001", BundleID: storeBundle,
		ProductID: subscriptionProductPrefix + "plus.monthly", Type: "Auto-Renewable Subscription",
		Environment: "Sandbox", AppAccountToken: owner, Quantity: 1,
		PurchaseDate: now.Add(-2 * time.Hour).UnixMilli(), ExpiresDate: now.Add(-time.Hour).UnixMilli(), SignedDate: now.UnixMilli()}
	apply := func(tn StoreTransaction, plan string, wantCredits int) {
		t.Helper()
		if err := RecordStore(ctx, db, tn, owner, false); err != nil {
			t.Fatal(err)
		}
		var got string
		var credits int
		if err := db.QueryRow(ctx, sqltest.ReadPlanCredits, owner).Scan(&got, &credits); err != nil || got != plan || credits != wantCredits {
			t.Fatalf("got %s with %d credits (%v)", got, credits, err)
		}
	}
	apply(first, "free", 100)
	renewal := first
	renewal.TransactionID, renewal.AppAccountToken = "6002", ""
	renewal.PurchaseDate, renewal.ExpiresDate = first.ExpiresDate, now.Add(time.Hour).UnixMilli()
	if bound, err := StoreNotificationOwner(ctx, db, renewal); err != nil || bound != owner {
		t.Fatal("missing renewal owner", err)
	}
	if err := RecordStore(ctx, db, renewal, stranger, false); err == nil {
		t.Fatal("another reader claimed a renewal")
	}
	apply(renewal, "plus", 2000)
	apply(renewal, "plus", 2000)
	upgrade := renewal
	upgrade.TransactionID, upgrade.ProductID = "6003", subscriptionProductPrefix+"pro.monthly"
	upgrade.PurchaseDate = now.Add(-time.Minute).UnixMilli()
	apply(upgrade, "pro", 10000)
	apply(renewal, "pro", 10000)
	upgrade.RevocationDate = now.UnixMilli()
	apply(upgrade, "free", 100)
}

func TestLateStoreRestorePreservesBothPaidPeriods(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	t.Setenv("STOREKIT_ENVIRONMENT", "Sandbox")
	var owner, order string
	if err := db.QueryRow(ctx, sqltest.CreateStoreReader).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	applePurchase := time.Date(2025, time.June, 1, 0, 0, 0, 0, time.UTC)
	alipayPayment := applePurchase.Add(24 * time.Hour)
	if err := db.QueryRow(ctx, sqltest.CreateHistoricalPlusOrder, owner, alipayPayment).Scan(&order); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, billingquery.ActivatePaidPeriod, order, "audit-trade", alipayPayment, owner); err != nil {
		t.Fatal(err)
	}
	receipt := StoreTransaction{
		TransactionID: "123456", ProductID: storeBundle + ".plus.30days", BundleID: storeBundle,
		Type: "Non-Renewing Subscription", Environment: "Sandbox", AppAccountToken: owner,
		Price: 20000, Currency: "CNY", Quantity: 1, PurchaseDate: applePurchase.UnixMilli(),
		SignedDate: alipayPayment.Add(24 * time.Hour).UnixMilli(),
	}
	for _, step := range []string{"first restore", "same receipt replayed"} {
		if err := RecordStore(ctx, db, receipt, owner, false); err != nil {
			t.Fatal(step, err)
		}
		var periods int
		var coveredHours float64
		if err := db.QueryRow(ctx, sqltest.PaidPeriodCoverage, owner).Scan(&periods, &coveredHours); err != nil {
			t.Fatal(step, err)
		}
		if periods != 2 || coveredHours != 60*24 {
			t.Errorf("%s: got %d paid periods covering %g days, want 2 covering 60 days", step, periods, coveredHours/24)
		}
	}
}
