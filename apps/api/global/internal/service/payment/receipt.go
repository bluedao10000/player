// Package payment independently verifies Base Mainnet and Base Sepolia USDC receipts.
package payment

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"folio.local/apps/api/global/internal/netroute"
	account "folio.local/apps/api/global/internal/service/reader"
)

const (
	BaseMainnet     = account.BaseMainnet
	BaseSepolia     = account.BaseSepolia
	BaseMainnetUSDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
	BaseSepoliaUSDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e"
	transferTopic   = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
)

func USDCToken(chain int64) string {
	switch chain {
	case BaseMainnet:
		return BaseMainnetUSDC
	case BaseSepolia:
		return BaseSepoliaUSDC
	default:
		return ""
	}
}

type Status string

const (
	Pending       Status = "pending"
	Confirming    Status = "confirming"
	Verified      Status = "verified"
	Failed        Status = "failed"
	Mismatch      Status = "mismatch"
	Underpaid     Status = "underpaid"
	Overpaid      Status = "overpaid"
	OutsideWindow Status = "outside_window"
	Reorganized   Status = "reorganized"
)

type Quote struct {
	Chain                   int64
	Payer, Treasury, Amount string
	CreatedAt, ExpiresAt    time.Time
	Confirmations           uint64
}

type Observation struct {
	Status         Status  `json:"status"`
	Provisional    Status  `json:"provisional_status,omitempty"`
	BlockHash      string  `json:"block_hash,omitempty"`
	LogIndex       string  `json:"log_index,omitempty"`
	Observed       string  `json:"observed_token_units,omitempty"`
	ReceiptBlock   *uint64 `json:"receipt_block,omitempty"`
	LatestBlock    *uint64 `json:"latest_block,omitempty"`
	FinalizedBlock *uint64 `json:"finalized_block,omitempty"`
}

var addressPattern = regexp.MustCompile(`^0x[0-9a-f]{40}$`)
var hashPattern = regexp.MustCompile(`^0x[0-9a-f]{64}$`)
var decimalPattern = regexp.MustCompile(`^[1-9][0-9]{0,77}$`)

type rpcClient struct {
	endpoint string
	client   *http.Client
}

func (rpc rpcClient) call(ctx context.Context, method string, params []any, result any) error {
	if params == nil {
		params = []any{}
	}
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rpc.endpoint, bytes.NewReader(body))
	if err != nil {
		return errors.New("invalid RPC request")
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := rpc.client.Do(req)
	if err != nil {
		return fmt.Errorf("RPC %s failed", method)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("RPC %s returned HTTP %d", method, res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1_048_577))
	if err != nil || len(raw) > 1_048_576 {
		return fmt.Errorf("RPC %s response could not be read", method)
	}
	var envelope struct {
		Result  json.RawMessage
		Error   json.RawMessage
		JSONRPC string
		ID      int
	}
	if json.Unmarshal(raw, &envelope) != nil || envelope.ID != 1 || envelope.JSONRPC != "2.0" ||
		len(envelope.Result) == 0 || (len(envelope.Error) != 0 && string(envelope.Error) != "null") {
		return fmt.Errorf("invalid RPC %s response", method)
	}
	if err := json.Unmarshal(envelope.Result, result); err != nil {
		return fmt.Errorf("invalid RPC %s result", method)
	}
	return nil
}

func dialRPC(endpoint string, loopback bool) (rpcClient, error) {
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || strings.Contains(endpoint, "#") ||
		(parsed.Scheme != "https" && !(loopback && parsed.Scheme == "http" &&
			(parsed.Hostname() == "127.0.0.1" || parsed.Hostname() == "::1" || parsed.Hostname() == "localhost"))) {
		return rpcClient{}, errors.New("invalid RPC endpoint")
	}
	return rpcClient{endpoint: parsed.String(), client: &http.Client{
		Timeout: 8 * time.Second, Transport: netroute.DefaultTransport(),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (rpc rpcClient) checkChain(ctx context.Context, expected int64) error {
	var raw string
	if err := rpc.call(ctx, "eth_chainId", nil, &raw); err != nil {
		return err
	}
	chain, err := quantity(raw)
	if err != nil || chain != uint64(expected) {
		return errors.New("unexpected RPC chain")
	}
	return nil
}

func quantity(raw string) (uint64, error) {
	digits, ok := strings.CutPrefix(raw, "0x")
	if !ok || digits == "" || (len(digits) > 1 && digits[0] == '0') {
		return 0, errors.New("invalid RPC quantity")
	}
	return strconv.ParseUint(digits, 16, 64)
}

type transferLog struct {
	Address, Data, LogIndex, TransactionHash, BlockHash string
	Topics                                              []string
	Removed                                             bool
}

type receipt struct {
	TransactionHash, BlockHash, BlockNumber, From, To, Status string
	Logs                                                      []transferLog
}

type block struct {
	Number, Hash, Timestamp string
}

func addressTopic(address string) string {
	return "0x" + strings.Repeat("0", 24) + address[2:]
}

// Observe reports transaction evidence only. The caller owns immutable quotes,
// association uniqueness and final entitlement writes.
func Observe(ctx context.Context, endpoint, hash string, quote Quote) (Observation, error) {
	hash = strings.ToLower(hash)
	quote.Payer, quote.Treasury = strings.ToLower(quote.Payer), strings.ToLower(quote.Treasury)
	if !hashPattern.MatchString(hash) || !addressPattern.MatchString(quote.Payer) ||
		!addressPattern.MatchString(quote.Treasury) || quote.Payer == quote.Treasury ||
		quote.Payer == "0x"+strings.Repeat("0", 40) || quote.Treasury == "0x"+strings.Repeat("0", 40) ||
		!decimalPattern.MatchString(quote.Amount) || quote.Confirmations == 0 ||
		quote.CreatedAt.IsZero() || !quote.ExpiresAt.After(quote.CreatedAt) {
		return Observation{}, errors.New("invalid payment quote or transaction hash")
	}
	quoteAmount, _ := new(big.Int).SetString(quote.Amount, 10)
	if quoteAmount.BitLen() > 256 {
		return Observation{}, errors.New("token amount exceeds uint256")
	}
	// Calls made by the original Sepolia adapter leave Chain unset.
	if quote.Chain == 0 {
		quote.Chain = BaseSepolia
	}
	token := USDCToken(quote.Chain)
	if token == "" {
		return Observation{}, errors.New("unsupported payment chain")
	}
	rpc, err := dialRPC(endpoint, true)
	if err != nil {
		return Observation{}, err
	}
	if err := rpc.checkChain(ctx, quote.Chain); err != nil {
		return Observation{}, err
	}
	var tx *receipt
	if err := rpc.call(ctx, "eth_getTransactionReceipt", []any{hash}, &tx); err != nil {
		return Observation{}, err
	}
	if tx == nil {
		return Observation{Status: Pending}, nil
	}
	if !strings.EqualFold(tx.TransactionHash, hash) || !hashPattern.MatchString(strings.ToLower(tx.BlockHash)) {
		return Observation{}, errors.New("receipt identity is invalid")
	}
	height, err := quantity(tx.BlockNumber)
	if err != nil {
		return Observation{}, err
	}
	var canonical *block
	if err := rpc.call(ctx, "eth_getBlockByNumber", []any{tx.BlockNumber, false}, &canonical); err != nil {
		return Observation{}, err
	}
	if canonical == nil || !strings.EqualFold(canonical.Hash, tx.BlockHash) {
		return Observation{Status: Reorganized}, nil
	}
	canonicalHeight, err := quantity(canonical.Number)
	if err != nil || canonicalHeight != height {
		return Observation{}, errors.New("canonical block height is invalid")
	}
	result := Observation{BlockHash: strings.ToLower(tx.BlockHash), ReceiptBlock: &height}
	if err := transferEvidence(tx, hash, token, quote, quoteAmount, &result); err != nil {
		return Observation{}, err
	}
	if result.Status == Confirming {
		timestamp, err := quantity(canonical.Timestamp)
		if err != nil || timestamp > uint64(1<<63-1) {
			return Observation{}, errors.New("invalid canonical block timestamp")
		}
		paidAt := time.Unix(int64(timestamp), 0)
		if paidAt.Before(quote.CreatedAt) || !paidAt.Before(quote.ExpiresAt) {
			result.Status = OutsideWindow
		}
	}
	outcome := result.Status
	result.Status = Confirming
	if outcome != Confirming {
		result.Provisional = outcome
	}
	var latestValue string
	if err := rpc.call(ctx, "eth_blockNumber", nil, &latestValue); err != nil {
		return Observation{}, err
	}
	latest, err := quantity(latestValue)
	if err != nil {
		return Observation{}, err
	}
	result.LatestBlock = &latest
	if latest >= height && latest-height >= quote.Confirmations-1 {
		var finalized *block
		if err := rpc.call(ctx, "eth_getBlockByNumber", []any{"finalized", false}, &finalized); err != nil {
			return Observation{}, err
		}
		if finalized != nil {
			finalizedHeight, err := quantity(finalized.Number)
			if err != nil {
				return Observation{}, err
			}
			result.FinalizedBlock = &finalizedHeight
			if finalizedHeight >= height {
				var recheck *block
				if err := rpc.call(ctx, "eth_getBlockByNumber", []any{tx.BlockNumber, false}, &recheck); err != nil {
					return Observation{}, err
				}
				if recheck == nil || !strings.EqualFold(recheck.Hash, tx.BlockHash) {
					return Observation{Status: Reorganized}, nil
				}
				recheckHeight, err := quantity(recheck.Number)
				if err != nil || recheckHeight != height {
					return Observation{}, errors.New("invalid final canonical block height")
				}
				result.Provisional = ""
				result.Status = outcome
				if outcome == Confirming {
					result.Status = Verified
				}
			}
		}
	}
	return result, nil
}

func transferEvidence(tx *receipt, hash, token string, quote Quote, amount *big.Int, result *Observation) error {
	switch tx.Status {
	case "0x0":
		result.Status = Failed
		return nil
	case "0x1":
	default:
		return errors.New("invalid receipt status")
	}
	result.Status = Mismatch
	if !strings.EqualFold(tx.From, quote.Payer) || !strings.EqualFold(tx.To, token) {
		return nil
	}
	from, to := addressTopic(quote.Payer), addressTopic(quote.Treasury)
	for _, log := range tx.Logs {
		if log.Removed || !strings.EqualFold(log.Address, token) || len(log.Topics) != 3 ||
			!strings.EqualFold(log.Topics[0], transferTopic) || !strings.EqualFold(log.Topics[1], from) ||
			!strings.EqualFold(log.Topics[2], to) {
			continue
		}
		if result.LogIndex != "" {
			result.Status = Mismatch
			return nil
		}
		if !strings.EqualFold(log.TransactionHash, hash) || !strings.EqualFold(log.BlockHash, tx.BlockHash) ||
			!hashPattern.MatchString(strings.ToLower(log.Data)) {
			return errors.New("invalid transfer log evidence")
		}
		if _, err := quantity(log.LogIndex); err != nil {
			return err
		}
		result.LogIndex = log.LogIndex
		seen, _ := new(big.Int).SetString(log.Data[2:], 16)
		result.Observed = seen.String()
		switch seen.Cmp(amount) {
		case -1:
			result.Status = Underpaid
		case 1:
			result.Status = Overpaid
		default:
			result.Status = Confirming
		}
	}
	return nil
}
