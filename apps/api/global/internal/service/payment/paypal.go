package payment

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/singleflight"

	"folio.local/apps/api/global/internal/netroute"
	q "folio.local/apps/api/global/internal/repository/queries/billing"
	identity "folio.local/apps/api/global/internal/repository/queries/reader"
	account "folio.local/apps/api/global/internal/service/reader"
)

var (
	ErrPayPalFinalized   = errors.New("order_finalized")
	ErrPayPalNotApproved = errors.New("paypal_not_approved")
	ErrPayPalRefunded    = errors.New("paypal_refunded")
	ErrPayPalDeclined    = errors.New("paypal_declined")
	ErrPayPalMismatch    = errors.New("paypal_mismatch")
	ErrPayPalSignature   = errors.New("invalid_signature")

	paypalOrderID   = regexp.MustCompile(`^[A-Z0-9]{1,36}$`)
	paypalCaptureID = regexp.MustCompile(`^[A-Za-z0-9]{1,36}$`)
	unsignedInteger = regexp.MustCompile(`^[0-9]+$`)
	paypalAmount    = regexp.MustCompile(`^([0-9]{1,8})(?:\.([0-9]{1,2}))?$`)
)

const (
	paypalOrderAPI    = "/v2/checkout/orders"
	paypalReplayLimit = 5 * time.Hour
	paypalReplyLimit  = 1 << 20
)

type paypalToken struct {
	value string
	until time.Time
}

type PayPal struct {
	db             *pgxpool.Pool
	client         *http.Client
	env            string
	api            string
	approvalDigest string
	site           string
	clientID       string
	secret         string
	webhookID      string
	prices         map[string]int
	configured     bool
	sales          bool

	tokenMu sync.Mutex
	token   *paypalToken
	refresh singleflight.Group
}

// NewPayPal reads the private configuration for one fixed PayPal environment.
func NewPayPal(db *pgxpool.Pool, transport http.RoundTripper) *PayPal {
	environment := os.Getenv("PAYPAL_ENV")
	switch environment {
	case "sandbox":
		return newPayPal(db, transport, environment,
			"c205f35a132471efd9670c3fc12f396df620df0f819adf20ffae3b8c8afe6547",
			"909de0df0f80541729a3f0474251859e84c1a9d336c4fc6f9065df16298004d1")
	case "live":
		return newPayPal(db, transport, environment,
			"7300636dbf1489497f8f974c1047b29522b06d8ad32179b46337f135745fa843",
			"05303377d5ee8601bd54c0679141db61c5af81bcc9f20812f194dcff81850e11")
	default:
		return &PayPal{}
	}
}

// NewPayPalWithTestOrigins uses synthetic origins only with an injected test transport.
func NewPayPalWithTestOrigins(db *pgxpool.Pool, transport http.RoundTripper, api, approval string) *PayPal {
	env := os.Getenv("PAYPAL_ENV")
	if transport == nil || (env != "sandbox" && env != "live") {
		return &PayPal{}
	}
	for _, raw := range []string{api, approval} {
		origin := account.ParseGlobalOrigin(raw)
		if origin == nil || !strings.HasSuffix(origin.Hostname(), ".example.test") {
			return &PayPal{}
		}
	}
	rest := sha256.Sum256([]byte(api))
	browser := sha256.Sum256([]byte(approval))
	return newPayPal(db, transport, env, hex.EncodeToString(rest[:]), hex.EncodeToString(browser[:]))
}

func newPayPal(db *pgxpool.Pool, transport http.RoundTripper, environment, restDigest, approvalDigest string) *PayPal {
	if transport == nil {
		transport = netroute.DefaultTransport()
	}
	s := &PayPal{
		db: db, env: environment, api: os.Getenv("PAYPAL_API_ORIGIN"), approvalDigest: approvalDigest,
		clientID: os.Getenv("PAYPAL_CLIENT_ID"), secret: os.Getenv("PAYPAL_CLIENT_SECRET"),
		webhookID: os.Getenv("PAYPAL_WEBHOOK_ID"), prices: make(map[string]int),
		client: &http.Client{Transport: transport, Timeout: 8 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
	originDigest := sha256.Sum256([]byte(s.api))
	if restDigest == "" || hex.EncodeToString(originDigest[:]) != restDigest {
		return s
	}
	s.configured = paypalCredential(s.clientID) && paypalCredential(s.secret) && paypalCredential(s.webhookID)
	origin := account.ParseGlobalOrigin(os.Getenv("GLOBAL_SITE_URL"))
	if !s.configured || origin == nil || os.Getenv("PAYPAL_ENABLED") != "true" {
		return s
	}
	s.site = origin.String()
	for _, plan := range []string{"plus", "pro"} {
		raw := os.Getenv("PAYPAL_" + strings.ToUpper(plan) + "_USD_MINOR")
		minor, err := strconv.Atoi(raw)
		if !unsignedInteger.MatchString(raw) || err != nil || minor < 1 || minor > 99999999 {
			return s
		}
		s.prices[plan] = minor
	}
	s.sales = true
	return s
}

func paypalCredential(value string) bool {
	return utf8.ValidString(value) && value != "" && strings.IndexFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}) < 0
}

type PayPalOffer struct {
	Plan        string `json:"plan"`
	Currency    string `json:"currency"`
	AmountMinor int    `json:"amountMinor"`
	Credits     int    `json:"credits"`
	TermHours   int    `json:"termHours"`
	Environment string `json:"environment"`
}

func paypalCredits(plan string) int {
	switch plan {
	case "plus":
		return 125
	case "pro":
		return 625
	default:
		return 0
	}
}

func (s *PayPal) Offers(ctx context.Context) ([]PayPalOffer, error) {
	offers := []PayPalOffer{}
	if s == nil || !s.sales {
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
		if credits == paypalCredits(plan) {
			offers = append(offers, PayPalOffer{plan, "USD", s.prices[plan], credits, 720, s.env})
		}
	}
	if rows.Err() != nil {
		return nil, rows.Err()
	}
	if len(offers) != 2 {
		return []PayPalOffer{}, nil
	}
	return offers, nil
}

func (s *PayPal) Sandbox(ctx context.Context) (bool, error) {
	if s == nil || !s.sales || s.env != "sandbox" {
		return false, nil
	}
	offers, err := s.Offers(ctx)
	return len(offers) == 2, err
}

func (s *PayPal) salesReady(ctx context.Context) error {
	offers, err := s.Offers(ctx)
	if err != nil {
		return err
	}
	if len(offers) == 0 {
		return ErrUnavailable
	}
	return nil
}

func (s *PayPal) cachedToken() *paypalToken {
	s.tokenMu.Lock()
	defer s.tokenMu.Unlock()
	if s.token != nil && time.Now().Before(s.token.until) {
		return s.token
	}
	return nil
}

func (s *PayPal) accessToken(ctx context.Context) (*paypalToken, error) {
	if token := s.cachedToken(); token != nil {
		return token, nil
	}
	result := s.refresh.DoChan("token", func() (any, error) {
		if token := s.cachedToken(); token != nil {
			return token, nil
		}
		start := time.Now()
		// One canceled request must not cancel a refresh shared by other callers.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.api+"/v1/oauth2/token", strings.NewReader("grant_type=client_credentials"))
		if err != nil {
			return nil, ErrUnavailable
		}
		req.SetBasicAuth(s.clientID, s.secret)
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		status, raw, err := s.send(req)
		var reply struct {
			Token   string `json:"access_token"`
			Expires int64  `json:"expires_in"`
		}
		if err != nil || status != 200 || !decodePayPalObject(raw, &reply) ||
			!paypalCredential(reply.Token) || reply.Expires <= 0 || reply.Expires > int64((1<<63-1)/time.Second) {
			return nil, ErrUnavailable
		}
		life := time.Duration(reply.Expires) * time.Second
		token := &paypalToken{reply.Token, start.Add(life - min(time.Minute, life/2))}
		s.tokenMu.Lock()
		s.token = token
		s.tokenMu.Unlock()
		return token, nil
	})
	select {
	case <-ctx.Done():
		return nil, ErrUnavailable
	case response := <-result:
		if response.Err != nil {
			return nil, response.Err
		}
		return response.Val.(*paypalToken), nil
	}
}

func (s *PayPal) send(req *http.Request) (int, []byte, error) {
	res, err := s.client.Do(req)
	if err != nil {
		return 0, nil, ErrUnavailable
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, paypalReplyLimit+1))
	if err != nil || len(body) > paypalReplyLimit {
		return res.StatusCode, nil, ErrUnavailable
	}
	return res.StatusCode, body, nil
}

func (s *PayPal) call(ctx context.Context, method, path, requestID string, body []byte) (int, []byte, error) {
	for attempt := 0; attempt < 2; attempt++ {
		token, err := s.accessToken(ctx)
		if err != nil {
			return 0, nil, err
		}
		req, err := http.NewRequestWithContext(ctx, method, s.api+path, bytes.NewReader(body))
		if err != nil {
			return 0, nil, ErrUnavailable
		}
		req.Header.Set("Authorization", "Bearer "+token.value)
		req.Header.Set("Accept", "application/json")
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if requestID != "" {
			req.Header.Set("PayPal-Request-Id", requestID)
			req.Header.Set("Prefer", "return=representation")
		}
		status, raw, err := s.send(req)
		if status != 401 {
			return status, raw, err
		}
		s.tokenMu.Lock()
		if s.token == token {
			s.token = nil
		}
		s.tokenMu.Unlock()
	}
	return 0, nil, ErrUnavailable
}

func decodePayPalObject(raw []byte, out any) bool {
	trimmed := bytes.TrimLeft(raw, " \t\r\n")
	return len(trimmed) > 0 && trimmed[0] == '{' && utf8.Valid(raw) && json.Unmarshal(raw, out) == nil
}

type PayPalOrder struct {
	ID          string     `json:"id"`
	OrderID     *string    `json:"orderId"`
	Plan        string     `json:"plan"`
	Currency    string     `json:"currency"`
	AmountMinor int        `json:"amountMinor"`
	Credits     int        `json:"credits"`
	TermHours   int        `json:"termHours"`
	Environment string     `json:"environment"`
	Status      string     `json:"status"`
	CreatedAt   time.Time  `json:"createdAt"`
	CapturedAt  *time.Time `json:"capturedAt"`
	StartsAt    *time.Time `json:"startsAt"`
	EndsAt      *time.Time `json:"endsAt"`
	RefundedAt  *time.Time `json:"refundedAt"`

	reader     string
	locale     string
	captureID  *string
	approveURL *string
}

func scanPayPalOrder(row pgx.Row) (PayPalOrder, error) {
	o := PayPalOrder{Currency: "USD", TermHours: 720}
	err := row.Scan(&o.ID, &o.reader, &o.Environment, &o.Plan, &o.AmountMinor, &o.Credits, &o.locale, &o.CreatedAt,
		&o.OrderID, &o.captureID, &o.approveURL, &o.Status, &o.CapturedAt, &o.StartsAt, &o.EndsAt, &o.RefundedAt)
	o.useUTC()
	return o, err
}

func (o *PayPalOrder) useUTC() {
	o.CreatedAt = o.CreatedAt.UTC()
	for _, value := range []*time.Time{o.CapturedAt, o.StartsAt, o.EndsAt, o.RefundedAt} {
		if value != nil {
			*value = value.UTC()
		}
	}
}

func (s *PayPal) History(ctx context.Context, reader string) ([]PayPalOrder, error) {
	history := []PayPalOrder{}
	if s == nil || (s.env != "live" && s.env != "sandbox") {
		return history, nil
	}
	if s.env == "sandbox" {
		active, err := s.Sandbox(ctx)
		if !active || err != nil {
			return history, err
		}
	}
	rows, err := s.db.Query(ctx, q.PayPalHistory, reader, s.env)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		order, err := scanPayPalOrder(rows)
		if err != nil {
			return nil, err
		}
		history = append(history, order)
	}
	return history, rows.Err()
}

type PayPalApproval struct {
	OrderID    string `json:"orderId"`
	ApproveURL string `json:"approveUrl"`
}

func paypalURL(raw string) *url.URL {
	if len(raw) == 0 || len(raw) > 4096 || strings.ContainsAny(raw, "\\#") ||
		strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Opaque != "" ||
		strings.ContainsRune(u.Path, '\\') || strings.IndexFunc(u.Path, unicode.IsControl) >= 0 {
		return nil
	}
	return u
}

func (s *PayPal) validApproval(raw, id string) bool {
	u := paypalURL(raw)
	if u == nil || !paypalOrderID.MatchString(id) {
		return false
	}
	digest := sha256.Sum256([]byte(u.Scheme + "://" + u.Host))
	if hex.EncodeToString(digest[:]) != s.approvalDigest {
		return false
	}
	query, err := url.ParseQuery(u.RawQuery)
	tokens, hasToken := query["token"]
	return err == nil && (!hasToken || len(tokens) == 1 && tokens[0] == id)
}

func (s *PayPal) reserve(ctx context.Context, reader, request, plan, locale string) (PayPalOrder, error) {
	var order PayPalOrder
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := lockPayPalReader(ctx, tx, reader); err != nil {
			return err
		}
		existing, err := scanPayPalOrder(tx.QueryRow(ctx, q.PayPalByRequest, reader, request))
		if err == nil {
			if existing.Plan != plan || existing.locale != locale || existing.Environment != s.env {
				return ErrConflict
			}
			order = existing
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		var id string
		if err := tx.QueryRow(ctx, q.PayPalCreate, reader, request, s.env, plan, s.prices[plan], locale, paypalCredits(plan)).Scan(&id); err != nil {
			return err
		}
		order, err = scanPayPalOrder(tx.QueryRow(ctx, q.PayPalLockOrder, id, s.env))
		return err
	})
	return order, err
}

func (s *PayPal) Create(ctx context.Context, reader, request, plan, locale string) (PayPalApproval, error) {
	request = strings.ToLower(request)
	if !orderID.MatchString(request) || paypalCredits(plan) == 0 || account.ReaderLocale(locale) != locale {
		return PayPalApproval{}, ErrInvalid
	}
	if err := s.salesReady(ctx); err != nil {
		return PayPalApproval{}, err
	}
	order, err := s.reserve(ctx, reader, request, plan, locale)
	if err != nil {
		return PayPalApproval{}, err
	}
	if order.Status != "pending" {
		return PayPalApproval{}, ErrPayPalFinalized
	}
	if time.Since(order.CreatedAt) >= paypalReplayLimit {
		if order.OrderID != nil {
			remote, err := s.getOrder(ctx, *order.OrderID)
			if err != nil {
				return PayPalApproval{}, err
			}
			if !remote.matches(order, *order.OrderID) {
				return PayPalApproval{}, ErrPayPalMismatch
			}
		}
		return PayPalApproval{}, ErrPayPalFinalized
	}
	if order.OrderID != nil {
		if order.approveURL != nil && s.validApproval(*order.approveURL, *order.OrderID) {
			return PayPalApproval{*order.OrderID, *order.approveURL}, nil
		}
		return PayPalApproval{}, ErrPayPalFinalized
	}

	back := s.site + "/" + locale + "/me?paypal="
	payload, err := json.Marshal(map[string]any{
		"intent": "CAPTURE",
		"purchase_units": []paypalUnit{{CustomID: order.ID, Amount: paypalMoney{
			Currency: "USD", Value: fmt.Sprintf("%d.%02d", order.AmountMinor/100, order.AmountMinor%100)}}},
		"payment_source": map[string]any{"paypal": map[string]any{"experience_context": map[string]string{
			"shipping_preference": "NO_SHIPPING", "user_action": "PAY_NOW",
			"return_url": back + "return", "cancel_url": back + "cancel",
		}}},
	})
	if err != nil {
		return PayPalApproval{}, ErrUnavailable
	}
	status, raw, err := s.call(ctx, http.MethodPost, paypalOrderAPI, "create-"+order.ID, payload)
	var remote paypalRemoteOrder
	if err != nil || (status != 200 && status != 201) || !decodePayPalObject(raw, &remote) {
		return PayPalApproval{}, ErrUnavailable
	}
	link := ""
	seen := make(map[string]bool, 2)
	for _, candidate := range remote.Links {
		if candidate.Rel != "approve" && candidate.Rel != "payer-action" {
			continue
		}
		if seen[candidate.Rel] || candidate.Method != "GET" || !s.validApproval(candidate.Href, remote.ID) ||
			(link != "" && candidate.Href != link) {
			return PayPalApproval{}, ErrPayPalMismatch
		}
		seen[candidate.Rel] = true
		link = candidate.Href
	}
	if link == "" {
		return PayPalApproval{}, ErrPayPalMismatch
	}
	err = s.withOrderLock(ctx, order, func(tx pgx.Tx, locked PayPalOrder) error {
		if locked.Status != "pending" {
			return ErrPayPalFinalized
		}
		if locked.OrderID != nil && *locked.OrderID != remote.ID {
			return ErrPayPalMismatch
		}
		return tx.QueryRow(ctx, q.PayPalLinkOrder, order.ID, remote.ID, link).Scan(&link)
	})
	if err != nil {
		return PayPalApproval{}, err
	}
	if !s.validApproval(link, remote.ID) {
		return PayPalApproval{}, ErrPayPalMismatch
	}
	return PayPalApproval{remote.ID, link}, nil
}

func lockPayPalReader(ctx context.Context, tx pgx.Tx, reader string) error {
	var id string
	return tx.QueryRow(ctx, identity.LockReader, reader).Scan(&id)
}

func (s *PayPal) withOrderLock(ctx context.Context, order PayPalOrder, f func(pgx.Tx, PayPalOrder) error) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := lockPayPalReader(ctx, tx, order.reader); err != nil {
			return err
		}
		locked, err := scanPayPalOrder(tx.QueryRow(ctx, q.PayPalLockOrder, order.ID, s.env))
		if err != nil {
			return err
		}
		if locked.reader != order.reader || locked.Plan != order.Plan || locked.AmountMinor != order.AmountMinor ||
			locked.Credits != order.Credits || locked.locale != order.locale {
			return ErrPayPalMismatch
		}
		return f(tx, locked)
	})
}

type paypalMoney struct {
	Currency string `json:"currency_code"`
	Value    string `json:"value"`
}

func (m paypalMoney) minor() (int, bool) {
	parts := paypalAmount.FindStringSubmatch(m.Value)
	if m.Currency != "USD" || parts == nil {
		return 0, false
	}
	dollars, _ := strconv.ParseInt(parts[1], 10, 64)
	cents, _ := strconv.Atoi((parts[2] + "00")[:2])
	minor := dollars*100 + int64(cents)
	return int(minor), minor > 0 && minor <= 99999999
}

func (m paypalMoney) matches(want int) bool {
	minor, ok := m.minor()
	return ok && minor == want
}

type paypalLink struct {
	Rel    string `json:"rel"`
	Href   string `json:"href"`
	Method string `json:"method"`
}

type paypalCapture struct {
	ID        string          `json:"id"`
	Status    string          `json:"status"`
	Amount    paypalMoney     `json:"amount"`
	CustomID  json.RawMessage `json:"custom_id"`
	Final     json.RawMessage `json:"final_capture"`
	CreatedAt *time.Time      `json:"create_time"`
	UpdatedAt *time.Time      `json:"update_time"`
}

func (c paypalCapture) matchesCustomID(id string) bool {
	if len(c.CustomID) == 0 {
		return true
	}
	var custom string
	return json.Unmarshal(c.CustomID, &custom) == nil && custom == id
}

type paypalPayments struct {
	Captures []paypalCapture `json:"captures"`
}

type paypalUnit struct {
	CustomID string          `json:"custom_id"`
	Amount   paypalMoney     `json:"amount"`
	Payments *paypalPayments `json:"payments,omitempty"`
}

type paypalRemoteOrder struct {
	ID     string       `json:"id"`
	Intent string       `json:"intent"`
	Status string       `json:"status"`
	Units  []paypalUnit `json:"purchase_units"`
	Links  []paypalLink `json:"links"`
}

func (r paypalRemoteOrder) matches(o PayPalOrder, orderID string) bool {
	return paypalOrderID.MatchString(orderID) && r.ID == orderID && r.Intent == "CAPTURE" &&
		(o.OrderID == nil || *o.OrderID == orderID) && len(r.Units) == 1 &&
		r.Units[0].CustomID == o.ID && r.Units[0].Amount.matches(o.AmountMinor)
}

func (s *PayPal) getOrder(ctx context.Context, id string) (paypalRemoteOrder, error) {
	var remote paypalRemoteOrder
	if !paypalOrderID.MatchString(id) {
		return remote, ErrPayPalMismatch
	}
	status, raw, err := s.call(ctx, http.MethodGet, paypalOrderAPI+"/"+id, "", nil)
	if err != nil || status != 200 || !decodePayPalObject(raw, &remote) {
		return remote, ErrUnavailable
	}
	return remote, nil
}

type paypalResolution struct {
	orderID    string
	captureID  string
	status     string
	capturedAt *time.Time
}

func (r paypalResolution) matches(order PayPalOrder) bool {
	return (order.OrderID == nil || *order.OrderID == r.orderID) &&
		(r.captureID == "" || order.captureID == nil || *order.captureID == r.captureID)
}

func verifyPayPalCapture(remote paypalRemoteOrder, order PayPalOrder, expectedOrder, expectedCapture string) (paypalResolution, error) {
	if !remote.matches(order, expectedOrder) {
		return paypalResolution{}, ErrPayPalMismatch
	}
	result := paypalResolution{orderID: expectedOrder}
	unit := remote.Units[0]
	if unit.Payments == nil || len(unit.Payments.Captures) != 1 {
		return result, ErrPayPalMismatch
	}
	capture := unit.Payments.Captures[0]
	result.captureID = capture.ID
	if !paypalCaptureID.MatchString(capture.ID) || (expectedCapture != "" && capture.ID != expectedCapture) ||
		!result.matches(order) || !capture.Amount.matches(order.AmountMinor) ||
		!capture.matchesCustomID(order.ID) ||
		(len(capture.Final) != 0 && string(capture.Final) != "true") {
		return result, ErrPayPalMismatch
	}
	switch capture.Status {
	case "COMPLETED":
		if remote.Status != "COMPLETED" {
			return result, ErrPayPalMismatch
		}
		result.status = "paid"
		result.capturedAt = capture.UpdatedAt
		if result.capturedAt == nil {
			result.capturedAt = capture.CreatedAt
		}
	case "PENDING":
		if remote.Status != "COMPLETED" && remote.Status != "APPROVED" {
			return result, ErrPayPalMismatch
		}
		result.status = "pending"
	case "REFUNDED", "PARTIALLY_REFUNDED", "REVERSED":
		result.status = "refunded"
	case "DECLINED", "FAILED":
		result.status = "failed"
	default:
		return result, ErrUnavailable
	}
	return result, nil
}

// captureRepresentation distinguishes an omitted field from conflicting evidence
// in a successful capture POST before consulting the canonical order.
func (r paypalRemoteOrder) captureRepresentation(order PayPalOrder, id string) (complete, compatible bool) {
	if (r.ID != "" && r.ID != id) || (r.Intent != "" && r.Intent != "CAPTURE") || len(r.Units) > 1 {
		return false, false
	}
	if len(r.Units) == 0 {
		return false, true
	}
	unit := r.Units[0]
	if (unit.CustomID != "" && unit.CustomID != order.ID) || !unit.Amount.compatible(order.AmountMinor) {
		return false, false
	}
	if unit.Payments == nil || len(unit.Payments.Captures) == 0 {
		return false, true
	}
	if len(unit.Payments.Captures) != 1 {
		return false, false
	}
	capture := unit.Payments.Captures[0]
	if (capture.ID != "" && (!paypalCaptureID.MatchString(capture.ID) ||
		(order.captureID != nil && *order.captureID != capture.ID))) ||
		!capture.Amount.compatible(order.AmountMinor) || !capture.matchesCustomID(order.ID) ||
		(len(capture.Final) != 0 && string(capture.Final) != "true") {
		return false, false
	}
	return r.ID != "" && r.Intent != "" && r.Status != "" && unit.CustomID != "" &&
		unit.Amount.Currency != "" && unit.Amount.Value != "" && capture.ID != "" && capture.Status != "" &&
		capture.Amount.Currency != "" && capture.Amount.Value != "", true
}

func (m paypalMoney) compatible(want int) bool {
	if m.Currency != "" && m.Currency != "USD" {
		return false
	}
	m.Currency = "USD"
	return m.Value == "" || m.matches(want)
}

func (s *PayPal) captureRemote(ctx context.Context, order PayPalOrder, remote paypalRemoteOrder, id string) (paypalResolution, error) {
	if !remote.matches(order, id) {
		return paypalResolution{}, ErrPayPalMismatch
	}
	if remote.Status == "VOIDED" {
		return paypalResolution{orderID: id, status: "cancelled"}, nil
	}
	payments := remote.Units[0].Payments
	if remote.Status == "COMPLETED" || (payments != nil && len(payments.Captures) != 0) {
		return verifyPayPalCapture(remote, order, id, "")
	}
	switch remote.Status {
	case "APPROVED":
	case "CREATED", "SAVED", "PAYER_ACTION_REQUIRED":
		return paypalResolution{}, ErrPayPalNotApproved
	default:
		return paypalResolution{}, ErrUnavailable
	}

	status, raw, err := s.call(ctx, http.MethodPost, paypalOrderAPI+"/"+id+"/capture", "capture-"+order.ID, []byte("{}"))
	var response paypalRemoteOrder
	if err == nil && (status == 201 || status == 200) && decodePayPalObject(raw, &response) {
		complete, compatible := response.captureRepresentation(order, id)
		if !compatible {
			return paypalResolution{}, ErrPayPalMismatch
		}
		if complete {
			return verifyPayPalCapture(response, order, id, "")
		}
	}
	// A response can be lost after PayPal charges the buyer. Recover using the
	// canonical order, including on ORDER_ALREADY_CAPTURED.
	remote, getErr := s.getOrder(ctx, id)
	if getErr != nil {
		return paypalResolution{}, getErr
	}
	if !remote.matches(order, id) {
		return paypalResolution{}, ErrPayPalMismatch
	}
	if remote.Status == "VOIDED" {
		return paypalResolution{orderID: id, status: "cancelled"}, nil
	}
	if remote.Status == "COMPLETED" || (remote.Units[0].Payments != nil && len(remote.Units[0].Payments.Captures) != 0) {
		return verifyPayPalCapture(remote, order, id, "")
	}
	if status == 422 && err == nil {
		var rejected struct {
			Details []struct {
				Issue string `json:"issue"`
			} `json:"details"`
		}
		if decodePayPalObject(raw, &rejected) {
			for _, detail := range rejected.Details {
				switch detail.Issue {
				case "ORDER_NOT_APPROVED", "PAYER_ACTION_REQUIRED":
					return paypalResolution{}, ErrPayPalNotApproved
				case "INSTRUMENT_DECLINED", "PAYMENT_DENIED", "TRANSACTION_REFUSED":
					return paypalResolution{}, ErrPayPalDeclined
				}
			}
		}
	}
	return paypalResolution{}, ErrUnavailable
}

// applyResolution runs with the reader and order locks held.
func applyResolution(ctx context.Context, tx pgx.Tx, order *PayPalOrder, result paypalResolution) error {
	if !result.matches(*order) {
		return ErrPayPalMismatch
	}
	if result.status == "refunded" {
		if err := tx.QueryRow(ctx, q.PayPalRefund, order.ID, optionalPayPalID(result.orderID),
			optionalPayPalID(result.captureID)).Scan(&order.RefundedAt); err != nil {
			return err
		}
		order.Status = "refunded"
	} else if order.Status != "pending" {
		return nil
	} else {
		switch result.status {
		case "paid":
			var start time.Time
			if err := tx.QueryRow(ctx, q.PayPalPeriodStart, order.reader, order.Environment).Scan(&start); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, q.PayPalGrant, order.ID, result.orderID, result.captureID, result.capturedAt, start).
				Scan(&order.CapturedAt, &order.StartsAt, &order.EndsAt); err != nil {
				return err
			}
		case "pending":
			if _, err := tx.Exec(ctx, q.PayPalLinkCapture, order.ID, result.orderID, result.captureID); err != nil {
				return err
			}
		case "failed", "cancelled":
			if _, err := tx.Exec(ctx, q.PayPalFinalize, order.ID, result.orderID, result.status); err != nil {
				return err
			}
		default:
			return ErrPayPalMismatch
		}
		order.Status = result.status
	}
	if result.orderID != "" {
		order.OrderID = &result.orderID
	}
	if result.captureID != "" {
		order.captureID = &result.captureID
	}
	order.useUTC()
	return nil
}

func optionalPayPalID(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func payPalCaptureStatus(order PayPalOrder) error {
	switch order.Status {
	case "pending", "paid":
		return nil
	case "refunded":
		return ErrPayPalRefunded
	case "failed":
		return ErrPayPalDeclined
	default:
		return ErrPayPalFinalized
	}
}

func (s *PayPal) Capture(ctx context.Context, reader, id string) (PayPalOrder, error) {
	if !paypalOrderID.MatchString(id) {
		return PayPalOrder{}, ErrInvalid
	}
	if err := s.salesReady(ctx); err != nil {
		return PayPalOrder{}, err
	}
	order, err := scanPayPalOrder(s.db.QueryRow(ctx, q.PayPalByOwner, reader, s.env, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return order, ErrNotFound
	}
	if err != nil {
		return order, err
	}
	if order.Status != "pending" {
		return order, payPalCaptureStatus(order)
	}
	remote, err := s.getOrder(ctx, id)
	if err != nil {
		return order, err
	}
	result, remoteErr := s.captureRemote(ctx, order, remote, id)
	err = s.withOrderLock(ctx, order, func(tx pgx.Tx, locked PayPalOrder) error {
		order = locked
		if remoteErr != nil {
			if order.Status == "pending" {
				return remoteErr
			}
			return nil
		}
		return applyResolution(ctx, tx, &order, result)
	})
	if err != nil {
		return order, err
	}
	return order, payPalCaptureStatus(order)
}
