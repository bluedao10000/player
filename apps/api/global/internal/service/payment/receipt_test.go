package payment

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/sha3"
)

func TestObserveBaseSepoliaUSDC(t *testing.T) {
	testHash := "0x" + strings.Repeat("a", 64)
	blockHash := "0x" + strings.Repeat("b", 64)
	payer := "0x" + strings.Repeat("1", 40)
	treasury := "0x" + strings.Repeat("2", 40)
	paymentTime := time.Unix(1_800_000_000, 0)
	quote := Quote{Payer: payer, Treasury: treasury, Amount: "100", Confirmations: 3,
		CreatedAt: paymentTime.Add(-time.Minute), ExpiresAt: paymentTime.Add(time.Minute)}
	testCases := []struct {
		name    string
		change  func(*receipt, *block, *string, *string, *bool)
		want    Status
		wantErr bool
	}{
		{name: "confirmed and finalized", want: Verified},
		{name: "head depth pending", want: Confirming, change: func(_ *receipt, _ *block, _ *string, head *string, _ *bool) { *head = "0x10" }},
		{name: "no receipt", want: Pending, change: func(_ *receipt, _ *block, _ *string, _ *string, pending *bool) { *pending = true }},
		{name: "wrong chain", wantErr: true, change: func(_ *receipt, _ *block, chain, _ *string, _ *bool) { *chain = "0x1" }},
		{name: "failed execution", want: Failed, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.Status = "0x0" }},
		{name: "wrong token", want: Mismatch, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.Logs[0].Address = payer }},
		{name: "wrong treasury", want: Mismatch, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.Logs[0].Topics[2] = addressTopic(payer) }},
		{name: "wrong payer", want: Mismatch, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.From = treasury }},
		{name: "underpayment", want: Underpaid, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.Logs[0].Data = fmt.Sprintf("0x%064x", 99) }},
		{name: "overpayment", want: Overpaid, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.Logs[0].Data = fmt.Sprintf("0x%064x", 101) }},
		{name: "duplicate transfer log", want: Mismatch, change: func(tx *receipt, _ *block, _, _ *string, _ *bool) { tx.Logs = append(tx.Logs, tx.Logs[0]) }},
		{name: "expired quote", want: OutsideWindow, change: func(_ *receipt, canonical *block, _, _ *string, _ *bool) {
			canonical.Timestamp = fmt.Sprintf("0x%x", quote.ExpiresAt.Unix())
		}},
		{name: "reorg", want: Reorganized, change: func(_ *receipt, canonical *block, _, _ *string, _ *bool) { canonical.Hash = testHash }},
	}
	signature := sha3.NewLegacyKeccak256()
	_, _ = signature.Write([]byte("Transfer(address,address,uint256)"))
	topic := "0x" + hex.EncodeToString(signature.Sum(nil))
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			tx := receipt{TransactionHash: testHash, BlockHash: blockHash, BlockNumber: "0x10",
				From: payer, To: BaseSepoliaUSDC, Status: "0x1", Logs: []transferLog{{
					TransactionHash: testHash, BlockHash: blockHash, LogIndex: "0x0",
					Address: BaseSepoliaUSDC, Data: fmt.Sprintf("0x%064x", 100),
					Topics: []string{topic, addressTopic(payer), addressTopic(treasury)},
				}}}
			canonical := block{Number: "0x10", Hash: blockHash, Timestamp: fmt.Sprintf("0x%x", paymentTime.Unix())}
			chain, head, pending := fmt.Sprintf("0x%x", BaseSepolia), "0x12", false
			if tc.change != nil {
				tc.change(&tx, &canonical, &chain, &head, &pending)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
					result = chain
				case "eth_getTransactionReceipt":
					if !pending {
						result = tx
					}
				case "eth_blockNumber":
					result = head
				case "eth_getBlockByNumber":
					if call.Params[0] == "finalized" {
						result = block{Number: head}
					} else {
						result = canonical
					}
				default:
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
			}))
			defer server.Close()
			got, err := Observe(context.Background(), server.URL, testHash, quote)
			if (err != nil) != tc.wantErr || got.Status != tc.want {
				t.Fatalf("got %+v, %v; want %s, wantErr=%v", got, err, tc.want, tc.wantErr)
			}
		})
	}
}
