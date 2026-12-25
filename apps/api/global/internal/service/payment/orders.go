package payment

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	q "folio.local/apps/api/global/internal/repository/queries/billing"
	identity "folio.local/apps/api/global/internal/repository/queries/reader"
	account "folio.local/apps/api/global/internal/service/reader"
)

var (
	ErrConflict    = errors.New("payment order conflict")
	ErrNotFound    = errors.New("payment order not found")
	ErrInvalid     = errors.New("invalid payment request")
	ErrUnavailable = errors.New("payment offers unavailable")
	orderID        = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
)

type endpoints struct{ primary, fallback string }

type Engine struct {
	db            *pgxpool.Pool
	rpcs          map[int64]endpoints
	chain         int64
	treasury      string
	confirmations int
	ttl           time.Duration
	prices        map[string]int64

	healthMu    sync.Mutex
	healthy     bool
	healthUntil time.Time
}

func New(db *pgxpool.Pool) *Engine {
	engine := &Engine{db: db, rpcs: make(map[int64]endpoints)}
	engine.chain, _ = strconv.ParseInt(os.Getenv("WALLET_CHAIN_ID"), 10, 64)
	selected := USDCToken(engine.chain) != ""
	current := endpoints{os.Getenv("WALLET_RPC_URL"), os.Getenv("WALLET_RPC_FALLBACK_URL")}
	valid := func(ep endpoints) bool {
		_, err := dialRPC(ep.primary, false)
		if ep.fallback != "" {
			if _, fallbackErr := dialRPC(ep.fallback, false); fallbackErr != nil {
				return false
			}
		}
		return err == nil
	}
	for _, network := range []struct {
		chain int64
		env   string
	}{
		{BaseMainnet, "WEB3_BASE_MAINNET_RPC_URL"}, {BaseSepolia, "WEB3_BASE_SEPOLIA_RPC_URL"},
	} {
		ep := endpoints{os.Getenv(network.env), os.Getenv(network.env + "_FALLBACK")}
		if network.chain == engine.chain && valid(current) {
			ep = current
		}
		if valid(ep) {
			engine.rpcs[network.chain] = ep
		}
	}
	if os.Getenv("WEB3_PAYMENT_ENABLED") != "true" || !selected || !valid(current) {
		return engine
	}
	engine.treasury = account.NormalizeWalletAddress(os.Getenv("TREASURY_ADDRESS"))
	confirmations, err := strconv.Atoi(os.Getenv("PAYMENT_CONFIRMATIONS"))
	if engine.treasury == "" || err != nil || confirmations < 1 || confirmations > 10000 {
		return engine
	}
	ttl, err := time.ParseDuration(os.Getenv("PAYMENT_ORDER_TTL"))
	if err != nil || ttl < time.Minute || ttl > time.Hour {
		return engine
	}
	prices := make(map[string]int64, 2)
	for _, plan := range []string{"plus", "pro"} {
		raw := os.Getenv("WEB3_" + strings.ToUpper(plan) + "_USD_MINOR")
		if plan == "pro" && raw == "" {
			continue
		}
		minor, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || minor < 1 || minor > math.MaxInt64/10000 {
			return engine
		}
		prices[plan] = minor
	}
	engine.prices, engine.confirmations, engine.ttl = prices, confirmations, ttl
	return engine
}

func (s *Engine) ready(ctx context.Context) bool {
	if len(s.prices) == 0 {
		return false
	}
	s.healthMu.Lock()
	defer s.healthMu.Unlock()
	if time.Now().Before(s.healthUntil) {
		return s.healthy
	}
	ep := s.rpcs[s.chain]
	check := func(url string) bool {
		if url == "" {
			return false
		}
		rpc, err := dialRPC(url, true)
		if err != nil {
			return false
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		return rpc.checkChain(ctx, s.chain) == nil
	}
	s.healthy = check(ep.primary) || check(ep.fallback)
	if ctx.Err() == nil {
		s.healthUntil = time.Now().Add(15 * time.Second)
	}
	return s.healthy
}

type Offer struct {
	Plan      string `json:"plan"`
	Chain     int64  `json:"chain_id"`
	Token     string `json:"token"`
	Decimals  int    `json:"token_decimals"`
	Currency  string `json:"fiat_currency"`
	FiatMinor string `json:"fiat_minor"`
	Amount    string `json:"token_units"`
	Credits   int    `json:"credits"`
	TermHours int    `json:"term_hours"`
	Treasury  string `json:"treasury"`
}

func (s *Engine) Offers(ctx context.Context) ([]Offer, error) {
	offers := []Offer{}
	if !s.ready(ctx) {
		return offers, nil
	}
	rows, err := s.db.Query(ctx, q.Web3OfferCredits)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var plan string
		var credits int
		if err := rows.Scan(&plan, &credits); err != nil {
			return nil, err
		}
		if minor := s.prices[plan]; minor > 0 {
			offers = append(offers, Offer{Plan: plan, Chain: s.chain, Token: USDCToken(s.chain), Decimals: 6, Currency: "USD",
				FiatMinor: strconv.FormatInt(minor, 10), Amount: strconv.FormatInt(minor*10000, 10),
				Credits: credits, TermHours: 720, Treasury: s.treasury})
		}
	}
	return offers, rows.Err()
}

type Web3Order struct {
	Offer
	ID            string          `json:"id"`
	Payer         string          `json:"payer"`
	Confirmations int             `json:"confirmations"`
	Created       time.Time       `json:"created_at"`
	Expires       time.Time       `json:"expires_at"`
	Starts        *time.Time      `json:"starts_at,omitempty"`
	Ends          *time.Time      `json:"ends_at,omitempty"`
	Attempts      json.RawMessage `json:"attempts"`
}

func readWeb3Order(row pgx.Row) (Web3Order, error) {
	order := Web3Order{Offer: Offer{Currency: "USD"}, Attempts: json.RawMessage("[]")}
	err := row.Scan(&order.ID, &order.Plan, &order.FiatMinor, &order.Amount, &order.Decimals, &order.Chain, &order.Token,
		&order.Payer, &order.Treasury, &order.Confirmations, &order.Credits, &order.TermHours, &order.Created, &order.Expires)
	return order, err
}

func (s *Engine) Create(ctx context.Context, reader, request, plan, payer string) (order Web3Order, err error) {
	payer = account.NormalizeWalletAddress(payer)
	if !orderID.MatchString(request) || payer == "" || (plan != "plus" && plan != "pro") {
		return order, ErrInvalid
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, identity.LockReader, reader); err != nil {
			return err
		}
		existing, err := readWeb3Order(tx.QueryRow(ctx, q.Web3ByRequest, reader, request))
		if err == nil {
			if existing.Payer != payer || existing.Plan != plan {
				return ErrConflict
			}
			order = existing
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if minor := s.prices[plan]; minor == 0 || !s.ready(ctx) {
			return ErrUnavailable
		}
		if payer == s.treasury {
			return ErrInvalid
		}
		var owned bool
		if err := tx.QueryRow(ctx, q.Web3WalletOwned, reader, payer).Scan(&owned); err != nil {
			return err
		}
		if !owned {
			return ErrNotFound
		}
		scope := "payer:" + payer
		if _, err := tx.Exec(ctx, q.Web3LockCreate, scope); err != nil {
			return err
		}
		order, err = readWeb3Order(tx.QueryRow(ctx, q.Web3Create, reader, request, plan, s.prices[plan], s.chain,
			USDCToken(s.chain), payer, s.treasury, s.confirmations, s.ttl.Seconds()))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConflict
		}
		return err
	})
	return order, err
}

func (s *Engine) Order(ctx context.Context, reader, id string) (Web3Order, error) {
	if !orderID.MatchString(id) {
		return Web3Order{}, ErrNotFound
	}
	order, err := readWeb3Order(s.db.QueryRow(ctx, q.Web3ByID, reader, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Web3Order{}, ErrNotFound
	}
	if err != nil {
		return Web3Order{}, err
	}
	if err := s.db.QueryRow(ctx, q.Web3Attempts, id).Scan(&order.Attempts); err != nil {
		return Web3Order{}, err
	}
	err = s.db.QueryRow(ctx, q.Web3OrderTerm, id).Scan(&order.Starts, &order.Ends)
	if errors.Is(err, pgx.ErrNoRows) {
		err = nil
	}
	return order, err
}

func (s *Engine) History(ctx context.Context, reader string) (json.RawMessage, error) {
	var orders json.RawMessage
	err := s.db.QueryRow(ctx, q.Web3History, reader).Scan(&orders)
	return orders, err
}

func (s *Engine) Submit(ctx context.Context, reader, id, hash string) error {
	hash = strings.ToLower(hash)
	if !orderID.MatchString(id) {
		return ErrNotFound
	}
	if !hashPattern.MatchString(hash) {
		return ErrInvalid
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var chain int64
		err := tx.QueryRow(ctx, q.Web3OrderChain, reader, id).Scan(&chain)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, q.Web3LockOrder, id); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, q.Web3Submit, chain, hash, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 1 {
			_, err = tx.Exec(ctx, q.Web3Event, id, chain, hash, Pending, json.RawMessage("{}"))
			return err
		}
		var exists bool
		err = tx.QueryRow(ctx, q.Web3AttemptExists, id, chain, hash).Scan(&exists)
		if err == nil && !exists {
			return ErrConflict
		}
		return err
	})
}
