package payment

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio.local/apps/api/global/internal/service/membership"
	"folio.local/apps/api/global/internal/testsupport"
	sqltest "folio.local/apps/api/global/internal/testsupport/fixtures"
)

func TestSandboxOrderAndWatcherRecovery(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	payer := "0x" + strings.Repeat("1", 40)
	treasury := "0x" + strings.Repeat("2", 40)
	const request = "d42fd41a-90b6-46f0-9a2a-e0e0b24f5def"
	hash := "0x" + strings.Repeat("a", 64)
	blockHash := "0x" + strings.Repeat("b", 64)

	var healthy atomic.Bool
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !healthy.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		var call struct {
			Method string
			Params []any
		}
		if json.NewDecoder(r.Body).Decode(&call) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var result any
		switch call.Method {
		case "eth_chainId":
			result = fmt.Sprintf("0x%x", BaseSepolia)
		case "eth_getTransactionReceipt":
			transaction := call.Params[0].(string)
			result = receipt{TransactionHash: transaction, BlockHash: blockHash, BlockNumber: "0x10",
				From: payer, To: BaseSepoliaUSDC, Status: "0x1", Logs: []transferLog{{
					TransactionHash: transaction, BlockHash: blockHash, LogIndex: "0x0",
					Address: BaseSepoliaUSDC, Data: fmt.Sprintf("0x%064x", 50_000),
					Topics: []string{transferTopic, addressTopic(payer), addressTopic(treasury)},
				}}}
		case "eth_blockNumber":
			result = "0x12"
		case "eth_getBlockByNumber":
			result = block{Number: "0x10", Hash: blockHash, Timestamp: fmt.Sprintf("0x%x", time.Now().Add(time.Second).Unix())}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
	}))
	defer rpc.Close()

	for name, value := range map[string]string{
		"GLOBAL_TEST_PAYMENT_ENABLED": "true", "GLOBAL_TEST_PLUS_USD_MINOR": "5", "GLOBAL_TEST_PLUS_CREDITS": "12",
		"FOLIO_MARKET": "global", "WALLET_CHAIN_ID": "84532",
		"PAYMENT_CONFIRMATIONS": "2", "PAYMENT_ORDER_TTL": "10m",
		"TREASURY_ADDRESS": treasury, "WALLET_RPC_URL": rpc.URL, "WALLET_RPC_FALLBACK_URL": "",
	} {
		t.Setenv(name, value)
	}
	var owner, other string
	if err := db.QueryRow(ctx, sqltest.SeedTestPaymentReader, payer).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, sqltest.SeedTestPaymentReader, "0x"+strings.Repeat("3", 40)).Scan(&other); err != nil {
		t.Fatal(err)
	}

	sandbox, err := NewSandbox(db)
	if err != nil {
		t.Fatal(err)
	}
	order, err := sandbox.Create(ctx, owner, request, payer)
	if err != nil || order.Chain != BaseSepolia || order.Amount != "50000" || order.FiatMinor != "5" {
		t.Fatalf("quote: %+v %v", order, err)
	}
	t.Setenv("GLOBAL_TEST_PLUS_USD_MINOR", "7")
	t.Setenv("GLOBAL_TEST_PLUS_CREDITS", "13")
	restarted, err := NewSandbox(db)
	if err != nil {
		t.Fatal(err)
	}
	replayed, err := restarted.Create(ctx, owner, request, payer)
	if err != nil || replayed.ID != order.ID || replayed.Amount != order.Amount {
		t.Fatalf("retry did not preserve the quote: %+v %v", replayed, err)
	}
	if _, err := restarted.Create(ctx, owner, "d42fd41a-90b6-46f0-9a2a-e0e0b24f5dee", payer); !errors.Is(err, ErrConflict) {
		t.Fatalf("overlapping payment window returned %v", err)
	}
	if _, err := sandbox.Order(ctx, other, order.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-owner can access order: %v", err)
	}
	if err := sandbox.Submit(ctx, other, order.ID, hash); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-owner can submit payment: %v", err)
	}
	for range 2 {
		if err := sandbox.Submit(ctx, owner, order.ID, hash); err != nil {
			t.Fatal(err)
		}
	}
	// Only the archived watcher can recover this submitted test order.
	currentRPC := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("current verifier requested a receipt for a legacy order")
	}))
	defer currentRPC.Close()
	t.Setenv("WEB3_BASE_SEPOLIA_RPC_URL", currentRPC.URL)
	t.Setenv("WEB3_BASE_SEPOLIA_RPC_URL_FALLBACK", "")
	current := New(db)
	if _, err := current.Order(ctx, owner, order.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("current checkout found a legacy order: %v", err)
	}
	if history, err := current.History(ctx, owner); err != nil || string(history) != "[]" {
		t.Fatalf("current history included a legacy order: %s %v", history, err)
	}
	if worked, err := current.CheckNext(ctx); worked || err != nil {
		t.Fatalf("current verifier claimed a legacy submission: %v %v", worked, err)
	}
	if worked, err := sandbox.CheckNext(ctx); err == nil || !worked {
		t.Fatalf("temporary RPC outage: %v %v", worked, err)
	}
	if worked, err := restarted.CheckNext(ctx); err != nil || worked {
		t.Fatalf("active lease was immediately reclaimed: %v %v", worked, err)
	}
	healthy.Store(true)
	if _, err := db.Exec(ctx, sqltest.MakeTestPaymentRetryable, order.ID); err != nil {
		t.Fatal(err)
	}
	if worked, err := restarted.CheckNext(ctx); err != nil || !worked {
		t.Fatalf("resumed check: %v %v", worked, err)
	}
	verified, err := sandbox.Order(ctx, owner, order.ID)
	if err != nil || !strings.Contains(string(verified.Attempts), `"status": "verified"`) {
		t.Fatalf("verified receipt not persisted: %s %v", verified.Attempts, err)
	}
	if err := sandbox.Submit(ctx, owner, order.ID, "0x"+strings.Repeat("c", 64)); err != nil {
		t.Fatal(err)
	}
	if worked, err := restarted.CheckNext(ctx); err != nil || !worked {
		t.Fatalf("duplicate payment check: %v %v", worked, err)
	}
	verified, err = sandbox.Order(ctx, owner, order.ID)
	if err != nil || strings.Count(string(verified.Attempts), `"status": "verified"`) != 2 ||
		!strings.Contains(string(verified.Attempts), `"status": "review"`) {
		t.Fatalf("duplicate transfer was not moved to reconciliation: %s %v", verified.Attempts, err)
	}
	summary, err := membership.TestSummary(ctx, db, owner)
	if err != nil || summary.Tier != "plus" || summary.Credits != "12" {
		t.Fatalf("membership must use the original snapshot and grant once: %+v, %v", summary, err)
	}
	before, err := membership.TestSummary(ctx, db, other)
	if err != nil || before.Tier != "free" || before.Credits != "0" {
		t.Fatalf("another reader received the credit grant: %+v, %v", before, err)
	}
	var count int
	if err := db.QueryRow(ctx, sqltest.CountTestPaymentEvents, order.ID).Scan(&count); err != nil || count != 4 {
		t.Fatalf("audit events: %d, %v", count, err)
	}
}
