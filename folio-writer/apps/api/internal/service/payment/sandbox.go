package payment

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	queries "anime-agent/api/internal/repository/queries/billing"
	"anime-agent/api/internal/service/membership"
)

var (
	ErrConflict = errors.New("payment order conflict")
	ErrNotFound = errors.New("payment order not found")
	ErrInvalid  = errors.New("invalid payment request")
	orderID     = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
)

type Sandbox struct {
	db            *pgxpool.Pool
	rpc           string
	fallback      string
	treasury      string
	minor         int64
	confirmations int
	ttl           time.Duration
	credits       *int64
}

func NewSandbox(db *pgxpool.Pool) (*Sandbox, error) {
	if os.Getenv("GLOBAL_TEST_PAYMENT_ENABLED") != "true" {
		return nil, nil
	}
	minor, priceErr := strconv.ParseInt(os.Getenv("GLOBAL_TEST_PLUS_USD_MINOR"), 10, 64)
	confirmations, confirmationErr := strconv.Atoi(os.Getenv("PAYMENT_CONFIRMATIONS"))
	ttl, ttlErr := time.ParseDuration(os.Getenv("PAYMENT_ORDER_TTL"))
	rpc, treasury := os.Getenv("WALLET_RPC_URL"), strings.ToLower(os.Getenv("TREASURY_ADDRESS"))
	if os.Getenv("FOLIO_GLOBAL_READER") != "true" || os.Getenv("WALLET_CHAIN_ID") != "84532" ||
		priceErr != nil || minor <= 0 || confirmationErr != nil || confirmations < 1 ||
		confirmations > 10_000 || ttlErr != nil || ttl < time.Minute || ttl > time.Hour ||
		rpc == "" || !addressPattern.MatchString(treasury) || treasury == "0x"+strings.Repeat("0", 40) {
		return nil, errors.New("invalid Global test payment configuration")
	}
	var credits *int64
	if configured := os.Getenv("GLOBAL_TEST_PLUS_CREDITS"); configured != "" {
		value, err := strconv.ParseInt(configured, 10, 64)
		if err != nil || value <= 0 {
			return nil, errors.New("invalid test membership credit allowance")
		}
		credits = &value
	}
	return &Sandbox{db: db, rpc: rpc, fallback: os.Getenv("WALLET_RPC_FALLBACK_URL"),
		treasury: treasury, minor: minor, confirmations: confirmations, ttl: ttl, credits: credits}, nil
}

type TestOffer struct {
	TokenUnits string `json:"token_units"`
	Credits    string `json:"credits,omitempty"`
}

func (s *Sandbox) Offer() TestOffer {
	offer := TestOffer{TokenUnits: new(big.Int).Mul(big.NewInt(s.minor), big.NewInt(10_000)).String()}
	if s.credits != nil {
		offer.Credits = strconv.FormatInt(*s.credits, 10)
	}
	return offer
}

type Order struct {
	ID            string          `json:"id"`
	Offer         string          `json:"offer"`
	Currency      string          `json:"currency"`
	FiatMinor     string          `json:"fiat_minor"`
	Amount        string          `json:"token_units"`
	Decimals      int             `json:"token_decimals"`
	Chain         int64           `json:"chain_id"`
	Token         string          `json:"token"`
	Payer         string          `json:"payer"`
	Treasury      string          `json:"treasury"`
	Confirmations int             `json:"confirmations"`
	Created       time.Time       `json:"created_at"`
	Expires       time.Time       `json:"expires_at"`
	Attempts      json.RawMessage `json:"attempts,omitempty"`
}

func readOrder(row pgx.Row) (Order, error) {
	var order Order
	err := row.Scan(&order.ID, &order.Offer, &order.Currency, &order.FiatMinor, &order.Amount,
		&order.Decimals, &order.Chain, &order.Token, &order.Payer, &order.Treasury,
		&order.Confirmations, &order.Created, &order.Expires)
	return order, err
}

func (s *Sandbox) Create(ctx context.Context, reader, request, payer string) (order Order, err error) {
	payer = strings.ToLower(payer)
	if !orderID.MatchString(request) || !addressPattern.MatchString(payer) || payer == s.treasury {
		return Order{}, ErrInvalid
	}
	units := s.Offer().TokenUnits
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// A reader's request keys and a payer's possible transfer windows are
		// serialized independently, in that order, across service replicas.
		for _, scope := range []string{"reader:" + reader, "payer:" + payer} {
			if _, err := tx.Exec(ctx, queries.TestPaymentLockCreate, scope); err != nil {
				return err
			}
		}
		existing, err := readOrder(tx.QueryRow(ctx, queries.TestPaymentByRequest, reader, request))
		if err == nil {
			if existing.Payer != payer {
				return ErrConflict
			}
			order = existing
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		var linked bool
		if err := tx.QueryRow(ctx, queries.TestPaymentWalletOwned, reader, payer).Scan(&linked); err != nil {
			return err
		}
		if !linked {
			return ErrNotFound
		}
		order, err = readOrder(tx.QueryRow(ctx, queries.TestPaymentCreate, reader, request, s.minor, units, BaseSepoliaUSDC, payer,
			s.treasury, s.confirmations, s.ttl.Seconds(), s.credits))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConflict
		}
		return err
	})
	return order, err
}

func (s *Sandbox) Order(ctx context.Context, reader, id string) (Order, error) {
	if !orderID.MatchString(id) {
		return Order{}, ErrInvalid
	}
	order, err := readOrder(s.db.QueryRow(ctx, queries.TestPaymentByID, reader, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Order{}, ErrNotFound
	}
	if err != nil {
		return Order{}, err
	}
	err = s.db.QueryRow(ctx, queries.TestPaymentAttempts, id).Scan(&order.Attempts)
	return order, err
}

func (s *Sandbox) History(ctx context.Context, reader string) (json.RawMessage, error) {
	var orders json.RawMessage
	err := s.db.QueryRow(ctx, queries.TestPaymentHistory, reader).Scan(&orders)
	return orders, err
}

func (s *Sandbox) Submit(ctx context.Context, reader, id, hash string) error {
	hash = strings.ToLower(hash)
	if !orderID.MatchString(id) || !hashPattern.MatchString(hash) {
		return ErrInvalid
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var chain int64
		err := tx.QueryRow(ctx, queries.TestPaymentOrderChain, reader, id).Scan(&chain)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, queries.TestPaymentLockSubmission, id); err != nil {
			return err
		}
		inserted, err := tx.Exec(ctx, queries.TestPaymentSubmit, chain, hash, id)
		if err != nil {
			return err
		}
		if inserted.RowsAffected() == 1 {
			_, err = tx.Exec(ctx, queries.TestPaymentSubmittedEvent, id, chain, hash)
			return err
		}
		var owner string
		err = tx.QueryRow(ctx, queries.TestPaymentAttemptOwner, chain, hash, id).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && owner != id) {
			return ErrConflict
		}
		return err
	})
}

// CheckNext leases a single submitted hash. A crashed worker's lease expires
// without losing the attempt. Only the holder can update the stored evidence.
func (s *Sandbox) CheckNext(ctx context.Context) (bool, error) {
	var chain int64
	var hash, order, lease string
	var before Status
	var quote Quote
	err := s.db.QueryRow(ctx, queries.TestPaymentLease).Scan(&chain, &hash, &order, &lease, &before, &quote.Payer, &quote.Treasury,
		&quote.Amount, &quote.CreatedAt, &quote.ExpiresAt, &quote.Confirmations)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	observe := func(endpoint string) (Observation, error) {
		read, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		return Observe(read, endpoint, hash, quote)
	}
	result, err := observe(s.rpc)
	if err != nil && s.fallback != "" {
		result, err = observe(s.fallback)
	}
	if err != nil {
		return true, err
	}
	if time.Now().After(quote.ExpiresAt.Add(24*time.Hour)) && result.Status == Pending {
		result.Status = "review"
	}
	return true, pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if result.Status == Verified {
			for _, scope := range []string{"order:" + order, "transaction:" + hash} {
				if _, err := tx.Exec(ctx, queries.TestPaymentLockEvidence, scope); err != nil {
					return err
				}
			}
			var alreadyVerified bool
			if err := tx.QueryRow(ctx, queries.TestPaymentAlreadyVerified,
				order, chain, hash).Scan(&alreadyVerified); err != nil {
				return err
			}
			if alreadyVerified {
				result.Status = "review"
			}
		}
		raw, err := json.Marshal(result)
		if err != nil {
			return err
		}
		updated, err := tx.Exec(ctx, queries.TestPaymentSaveObservation,
			order, chain, hash, lease, result.Status, raw)
		if err != nil || updated.RowsAffected() == 0 || before == result.Status {
			return err
		}
		if result.Status == Verified {
			if err := membership.GrantTestOrder(ctx, tx, order); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, queries.TestPaymentObservedEvent,
			order, chain, hash, result.Status, raw)
		return err
	})
}
