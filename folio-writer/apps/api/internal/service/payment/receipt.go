// Package payment independently verifies Base Sepolia testnet ERC-20 receipts.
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
)

const (
	BaseSepolia     = 84532
	BaseSepoliaUSDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e"
	transferTopic   = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
)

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
	Payer, Treasury, Amount string
	CreatedAt, ExpiresAt    time.Time
	Confirmations           uint64
}

type Observation struct {
	Status         Status  `json:"status"`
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
	rpcURL, err := url.Parse(endpoint)
	if err != nil || rpcURL.Hostname() == "" || rpcURL.User != nil || rpcURL.Fragment != "" ||
		(rpcURL.Scheme != "https" && !(rpcURL.Scheme == "http" &&
			(rpcURL.Hostname() == "127.0.0.1" || rpcURL.Hostname() == "::1" || rpcURL.Hostname() == "localhost"))) {
		return Observation{}, errors.New("RPC endpoint must use HTTPS or loopback HTTP")
	}
	rpc := rpcClient{endpoint: rpcURL.String(), client: &http.Client{
		Timeout:       8 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	var chainValue string
	if err := rpc.call(ctx, "eth_chainId", nil, &chainValue); err != nil {
		return Observation{}, err
	}
	chain, err := quantity(chainValue)
	if err != nil || chain != BaseSepolia {
		return Observation{}, errors.New("RPC endpoint is not Base Sepolia")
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
	result := Observation{BlockHash: strings.ToLower(tx.BlockHash)}
	if tx.Status == "0x0" {
		result.Status = Failed
		return result, nil
	}
	if tx.Status != "0x1" {
		return Observation{}, errors.New("invalid receipt status")
	}
	result.Status = Mismatch
	if !strings.EqualFold(tx.From, quote.Payer) || !strings.EqualFold(tx.To, BaseSepoliaUSDC) {
		return result, nil
	}
	from, to := addressTopic(quote.Payer), addressTopic(quote.Treasury)
	for _, log := range tx.Logs {
		if log.Removed || !strings.EqualFold(log.Address, BaseSepoliaUSDC) || len(log.Topics) != 3 ||
			!strings.EqualFold(log.Topics[0], transferTopic) || !strings.EqualFold(log.Topics[1], from) ||
			!strings.EqualFold(log.Topics[2], to) {
			continue
		}
		if result.LogIndex != "" {
			return Observation{Status: Mismatch, BlockHash: result.BlockHash}, nil
		}
		if !strings.EqualFold(log.TransactionHash, hash) || !strings.EqualFold(log.BlockHash, tx.BlockHash) ||
			!hashPattern.MatchString(strings.ToLower(log.Data)) {
			return Observation{}, errors.New("invalid transfer log evidence")
		}
		if _, err := quantity(log.LogIndex); err != nil {
			return Observation{}, err
		}
		result.LogIndex = log.LogIndex
		seen, _ := new(big.Int).SetString(log.Data[2:], 16)
		result.Observed = seen.String()
		switch seen.Cmp(quoteAmount) {
		case -1:
			result.Status = Underpaid
		case 1:
			result.Status = Overpaid
		default:
			result.Status = Confirming
		}
	}
	if result.Status != Confirming {
		return result, nil
	}
	timestamp, err := quantity(canonical.Timestamp)
	if err != nil || timestamp > uint64(1<<63-1) {
		return Observation{}, errors.New("invalid canonical block timestamp")
	}
	paidAt := time.Unix(int64(timestamp), 0)
	if paidAt.Before(quote.CreatedAt) || !paidAt.Before(quote.ExpiresAt) {
		result.Status = OutsideWindow
		return result, nil
	}
	var latestValue string
	if err := rpc.call(ctx, "eth_blockNumber", nil, &latestValue); err != nil {
		return Observation{}, err
	}
	latest, err := quantity(latestValue)
	if err != nil {
		return Observation{}, err
	}
	result.ReceiptBlock = &height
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
				result.Status = Verified
			}
		}
	}
	return result, nil
}
