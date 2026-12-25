package reader

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/sha3"

	"folio.local/apps/api/global/internal/repository/database"
	readerqueries "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/payment"
	account "folio.local/apps/api/global/internal/service/reader"
	"folio.local/apps/api/global/internal/service/readerquota"
	"folio.local/apps/api/global/internal/testsupport"
	fixture "folio.local/apps/api/global/internal/testsupport/fixtures"
)

type globalReaderTest struct {
	router    *gin.Engine
	admin, db *pgxpool.Pool
	ctx       context.Context
	token, id string
}

func globalReaderRoleReady(t *testing.T, db *pgxpool.Pool) bool {
	t.Helper()
	var granted bool
	err := db.QueryRow(context.Background(), fixture.GlobalReaderRoleReady).Scan(&granted)
	if err != nil {
		t.Fatal(err)
	}
	return granted
}

func restrictedGlobalReader(t *testing.T, upgrade bool) *globalReaderTest {
	t.Helper()
	ctx := context.Background()
	admin := testsupport.Database(t)
	if _, err := admin.Exec(ctx, fixture.EnsureGlobalReaderAppRole); err != nil {
		t.Fatal(err)
	}
	if upgrade || !globalReaderRoleReady(t, admin) {
		if _, err := admin.Exec(ctx, fixture.RemoveGlobalReaderMigration); err != nil {
			t.Fatal(err)
		}
		var legacyID string
		if err := admin.QueryRow(ctx, fixture.GlobalReaderLegacyEmail, "legacy@example.test").Scan(&legacyID); err != nil {
			t.Fatal(err)
		}
		var legacyOrder string
		if err := admin.QueryRow(ctx, fixture.GlobalReaderLegacyQuote, legacyID).Scan(&legacyOrder); err != nil {
			t.Fatal(err)
		}
		upgraded, err := database.Open(ctx)
		if err != nil {
			t.Fatal(err)
		}
		upgraded.Close()
		var email string
		if err := admin.QueryRow(ctx, fixture.GlobalReaderLegacyEmailAccount, legacyID).Scan(&email); err != nil || email != "legacy@example.test" {
			t.Fatalf("legacy reader after 093 upgrade: %s %v", email, err)
		}
		var legacyQuotePresent bool
		if err := admin.QueryRow(ctx, fixture.GlobalReaderLegacyQuotePresent, legacyOrder).Scan(&legacyQuotePresent); err != nil || !legacyQuotePresent {
			t.Fatalf("legacy quote after 093 upgrade: %t %v", legacyQuotePresent, err)
		}
	}
	var migrated bool
	if err := admin.QueryRow(ctx, fixture.GlobalReaderMigrationPresent).Scan(&migrated); err != nil || !migrated {
		t.Fatalf("global migration: %t %v", migrated, err)
	}
	if _, err := admin.Exec(ctx, fixture.GlobalReaderLegacyPermissions); err != nil {
		t.Fatal(err)
	}
	cfg := admin.Config()
	cfg.ConnConfig.RuntimeParams["role"] = "reader_app"
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return &globalReaderTest{router: legacyGlobalTestRouter(), admin: admin, db: db, ctx: ctx}
}

func legacyGlobalTestRouter() *gin.Engine {
	// Exercise the pre-split private adapter in this fixture only. Neither
	// production router may use this header to select a market.
	router := gin.New()
	router.Use(func(c *gin.Context) {
		if c.GetHeader(globalContextHeader) == "global-v1" {
			c.Request = c.Request.WithContext(account.WithGlobal(c.Request.Context(), false))
		}
	})
	return router
}

func (a *globalReaderTest) request(t *testing.T, method, path string, data any, status int, trusted bool) gin.H {
	t.Helper()
	body, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(method, "/api/v1/reader/"+path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+a.token)
	req.Header.Set("X-Reader-ID", a.id)
	if trusted {
		req.Header.Set(globalContextHeader, "global-v1")
	}
	res := httptest.NewRecorder()
	a.router.ServeHTTP(res, req)
	if res.Code != status {
		t.Fatalf("%s %s got %d, want %d: %s", method, path, res.Code, status, res.Body)
	}
	if path == "methods" || path == "membership" {
		want := ""
		if trusted {
			want = "1"
		}
		if res.Header().Get("X-Global-Reader-Version") != want {
			t.Fatal("wrong site protocol version")
		}
	}
	var result gin.H
	if res.Body.Len() > 0 && strings.HasPrefix(res.Header().Get("Content-Type"), "application/json") {
		if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
	}
	return result
}

type mockGlobalGoogle struct{ claims account.GoogleIdentity }

func (m *mockGlobalGoogle) AuthorizationURL(state, nonce, verifier string) string {
	return "https://accounts.google.com/o/oauth2/v2/auth?state=" + state
}
func (m *mockGlobalGoogle) Exchange(context.Context, string, string, string) (account.GoogleIdentity, error) {
	return m.claims, nil
}

func TestGlobalReaderAuthAndWallet(t *testing.T) {
	a := restrictedGlobalReader(t, true)
	t.Setenv("GLOBAL_SITE_URL", "https://reader.example.test")
	t.Setenv("WALLET_CHAIN_ID", "84532")
	wallet, _ := walletConfiguration()
	google := &mockGlobalGoogle{claims: account.GoogleIdentity{Subject: "google-1", Email: "known@gmail.com", Authoritative: true}}
	code, delivery := "", ""
	service{db: a.db, google: google, wallet: wallet, payments: payment.New(a.db),
		mailReady: func() bool { return true },
		sendCode:  func(_ context.Context, email, c string) error { code, delivery = c, email; return nil },
	}.routes(a.router)
	req := func(method, path string, data any, status int) gin.H {
		return a.request(t, method, path, data, status, true)
	}
	a.request(t, "POST", "google/start", gin.H{}, 404, false)
	if domestic := a.request(t, "GET", "methods", nil, 200, false); len(domestic) != 1 {
		t.Fatal(domestic)
	}
	if global := req("GET", "methods", nil, 200); len(global) != 3 || global["wechat"] != false || global["google"] != true || global["wallet"] != true {
		t.Fatal(global)
	}
	req("POST", "membership/checkout", gin.H{}, 404)
	var known string
	if err := a.admin.QueryRow(a.ctx, fixture.GlobalReaderLegacyEmail, google.claims.Email).Scan(&known); err != nil {
		t.Fatal(err)
	}
	start := func(locale, target string) gin.H {
		result := req("POST", "google/start", gin.H{"locale": locale, "returnTo": target}, 200)
		u, err := url.Parse(result["url"].(string))
		if err != nil {
			t.Fatal(err)
		}
		return gin.H{"state": u.Query().Get("state"), "proof": result["proof"], "code": "accepted"}
	}
	finish := start("en", "/en/anime/tidepost#resume")
	proof := finish["proof"]
	finish["proof"] = strings.Repeat("1", 64)
	req("POST", "google/finish", finish, 400)
	finish["proof"] = proof
	first := req("POST", "google/finish", finish, 200)
	if first["returnTo"] != "/en/anime/tidepost#resume" {
		t.Fatal(first)
	}
	req("POST", "google/finish", finish, 400)
	a.token, a.id = first["token"].(string), known
	var matches bool
	if err := a.admin.QueryRow(a.ctx, fixture.GlobalReaderSessionMatches, tokenDigest(a.token), known).Scan(&matches); err != nil || !matches {
		t.Fatalf("wrong session digest: %t %v", matches, err)
	}
	if state := req("GET", "state", nil, 200); state["id"] != known || state["googleLinked"] != true || state["googleVerifiedEmail"] != google.claims.Email {
		t.Fatal(state)
	}

	req("POST", "google/start", gin.H{}, 409)
	req("POST", "wallet/challenge", gin.H{}, 409)
	req("POST", "logout", gin.H{}, 204)
	a.token = ""
	google.claims = account.GoogleIdentity{Subject: "google-1", Email: "new@example.test"}
	again := req("POST", "google/finish", start("ja", "/ja/me"), 200)
	a.token = again["token"].(string)
	if again["returnTo"] != "/ja/me" || req("GET", "state", nil, 200)["email"] != "known@gmail.com" {
		t.Fatal(again)
	}
	req("POST", "logout", gin.H{}, 204)
	a.token = ""
	google.claims = account.GoogleIdentity{Subject: "otp-sub", Email: "mailbox@example.test"}
	continuation := req("POST", "google/finish", start("zh", "/zh/../login"), 200)
	if continuation["returnTo"] != "/zh/me" || continuation["token"] != nil || delivery != "mailbox@example.test" {
		t.Fatal(continuation)
	}
	req("POST", "google/confirm-email", gin.H{"proof": strings.Repeat("2", 64), "code": code}, 400)
	badCode := "000000"
	if code == badCode {
		badCode = "000001"
	}
	req("POST", "google/confirm-email", gin.H{"proof": continuation["continuation"], "code": badCode}, 400)
	confirm := gin.H{"proof": continuation["continuation"], "code": code}
	confirmed := req("POST", "google/confirm-email", confirm, 200)
	req("POST", "google/confirm-email", confirm, 400)
	a.token = confirmed["token"].(string)
	state := req("GET", "state", nil, 200)
	a.id = state["id"].(string)
	if state["email"] != delivery || state["googleLinked"] != true {
		t.Fatal(state)
	}
	req("POST", "logout", gin.H{}, 204)
	a.token = ""
	google.claims = account.GoogleIdentity{Subject: "concurrent-sub", Email: "new@gmail.com", Authoritative: true}
	concurrent := start("ko", "/ko/me")
	callback, _ := json.Marshal(concurrent)
	statuses := make(chan int, 2)
	for range 2 {
		go func() {
			req := httptest.NewRequest("POST", "/api/v1/reader/google/finish", bytes.NewReader(callback))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(globalContextHeader, "global-v1")
			res := httptest.NewRecorder()
			a.router.ServeHTTP(res, req)
			statuses <- res.Code
		}()
	}
	finished := map[int]int{<-statuses: 1}
	finished[<-statuses]++
	if finished[200] != 1 || finished[400] != 1 {
		t.Fatalf("concurrent callback statuses %v", finished)
	}
	denied := start("ko", "/ko/me")
	delete(denied, "code")
	denied["denied"] = true
	if result := req("POST", "google/finish", denied, 400); result["error"] != "cancelled" || result["locale"] != "ko" {
		t.Fatal(result)
	}
	if result := req("POST", "google/finish", denied, 400); result["error"] != "expired" {
		t.Fatal(result)
	}
	google.claims = account.GoogleIdentity{Subject: "different-sub", Email: "known@gmail.com", Authoritative: true}
	req("POST", "google/finish", start("ko", "//external.example"), 409)

	key, address := globalWalletKey(t)
	challenge := req("POST", "wallet/challenge", gin.H{"address": address, "chainId": 84532}, 201)
	signed := signGlobalWallet(key, challenge)
	wrongProof := signed["proof"]
	signed["proof"] = strings.Repeat("3", 64)
	req("POST", "wallet/verify", signed, 400)
	signed["proof"] = wrongProof
	verified := req("POST", "wallet/verify", signed, 200)
	req("POST", "wallet/verify", signed, 400)
	a.token = verified["token"].(string)
	a.id = req("GET", "state", nil, 200)["id"].(string)
	req("POST", "wallet/unlink", gin.H{"address": address}, 409)
	otherKey, otherAddress := globalWalletKey(t)
	link := req("POST", "wallet/link/challenge", gin.H{"address": otherAddress, "chainId": 84532}, 201)
	req("POST", "wallet/link/verify", signGlobalWallet(otherKey, link), 204)
	req("POST", "wallet/unlink", gin.H{"address": address}, 204)
	after := req("GET", "state", nil, 200)["wallets"].([]any)
	if len(after) != 1 || after[0] != otherAddress {
		t.Fatal(after)
	}
}

func globalWalletKey(t *testing.T) (*secp256k1.PrivateKey, string) {
	t.Helper()
	key, err := secp256k1.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	hasher := sha3.NewLegacyKeccak256()
	_, _ = hasher.Write(key.PubKey().SerializeUncompressed()[1:])
	return key, "0x" + hex.EncodeToString(hasher.Sum(nil)[12:])
}

func signGlobalWallet(key *secp256k1.PrivateKey, challenge gin.H) gin.H {
	message := challenge["message"].(string)
	hasher := sha3.NewLegacyKeccak256()
	_, _ = fmt.Fprintf(hasher, "\x19Ethereum Signed Message:\n%d%s", len(message), message)
	sig := ecdsa.SignCompact(key, hasher.Sum(nil), false)
	return gin.H{"nonce": challenge["nonce"], "proof": challenge["proof"],
		"signature": "0x" + hex.EncodeToString(append(sig[1:], sig[0]))}
}

type paymentTestTransport func(*http.Request) (*http.Response, error)

func (fn paymentTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestGlobalMembershipChainMode(t *testing.T) {
	t.Setenv("FOLIO_MARKET", "global")
	t.Setenv("GLOBAL_SITE_URL", "https://reader.example.test")
	for _, tc := range []struct {
		name, chain, mode string
		want              int
	}{
		{"mainnet with stale sandbox mode", "8453", "sepolia-sandbox", 8453},
		{"explicit sepolia sandbox", "84532", "sepolia-sandbox", 84532},
		{"sepolia wallet with default entitlements", "84532", "", 8453},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("WALLET_CHAIN_ID", tc.chain)
			t.Setenv("WEB3_MEMBERSHIP_MODE", tc.mode)
			router := gin.New()
			var chain int
			router.Use(func(c *gin.Context) {
				c.Next()
				chain = account.GlobalChain(c.Request.Context())
			})
			Routes(router, nil)
			res := httptest.NewRecorder()
			router.ServeHTTP(res, httptest.NewRequest("GET", "/api/v1/global-reader/methods", nil))
			if res.Code != 200 || chain != tc.want {
				t.Fatalf("methods returned %d with entitlement chain %d, want 200 and %d", res.Code, chain, tc.want)
			}
		})
	}
}

func TestGlobalUSDCGrantsAndCredits(t *testing.T) {
	t.Setenv("FOLIO_MARKET", "")
	t.Setenv("WEB3_MEMBERSHIP_MODE", "sepolia-sandbox")
	a := restrictedGlobalReader(t, false)
	t.Setenv("GLOBAL_SITE_URL", "https://reader.example.test")
	t.Setenv("WALLET_CHAIN_ID", "8453")
	t.Setenv("WEB3_PAYMENT_ENABLED", "true")
	t.Setenv("WALLET_RPC_URL", "https://broken.example.test")
	t.Setenv("WALLET_RPC_FALLBACK_URL", "https://mainnet.example.test")
	t.Setenv("WEB3_BASE_SEPOLIA_RPC_URL", "https://sepolia.example.test")
	t.Setenv("TREASURY_ADDRESS", "0x"+strings.Repeat("c", 40))
	t.Setenv("WEB3_PLUS_USD_MINOR", "200")
	t.Setenv("WEB3_PRO_USD_MINOR", "500")
	t.Setenv("PAYMENT_CONFIRMATIONS", "2")
	t.Setenv("PAYMENT_ORDER_TTL", "2m")
	treasury := strings.ToLower("0x" + strings.Repeat("c", 40))
	key, payer := globalWalletKey(t)
	publishAt := time.Now().Add(-4 * time.Minute).Truncate(time.Second)
	blockHash := "0x" + strings.Repeat("d", 64)
	topic := func(address string) string { return "0x" + strings.Repeat("0", 24) + address[2:] }
	payments := map[string]int64{}
	previous := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = previous })
	http.DefaultTransport = paymentTestTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "broken.example.test" {
			return nil, fmt.Errorf("broken")
		}
		chain := int64(8453)
		if r.URL.Host == "sepolia.example.test" {
			chain = 84532
		}
		var call struct {
			Method string
			Params []json.RawMessage
		}
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			return nil, err
		}
		var result any
		switch call.Method {
		case "eth_chainId":
			result = fmt.Sprintf("0x%x", chain)
		case "eth_blockNumber":
			result = "0x12"
		case "eth_getBlockByNumber":
			height := "0x10"
			if string(call.Params[0]) == `"finalized"` {
				height = "0x11"
			}
			result = gin.H{"number": height, "hash": blockHash, "timestamp": fmt.Sprintf("0x%x", publishAt.Unix())}
		case "eth_getTransactionReceipt":
			var hash string
			_ = json.Unmarshal(call.Params[0], &hash)
			if units, ok := payments[hash]; ok {
				token := payment.USDCToken(chain)
				result = gin.H{"transactionHash": hash, "blockHash": blockHash, "blockNumber": "0x10", "from": payer, "to": token,
					"status": "0x1", "logs": []gin.H{{"address": token, "logIndex": "0x0", "transactionHash": hash, "blockHash": blockHash,
						"data": fmt.Sprintf("0x%064x", units), "topics": []string{
							"0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", topic(payer), topic(treasury)}}}}
			}
		default:
			t.Errorf("unexpected method %s", call.Method)
		}
		raw, _ := json.Marshal(gin.H{"jsonrpc": "2.0", "id": 1, "result": result})
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(raw))}, nil
	})
	engine := payment.New(a.db)
	Routes(a.router, a.db)
	req := func(method, path string, data any, status int) gin.H {
		return a.request(t, method, path, data, status, true)
	}
	challenge := req("POST", "wallet/challenge", gin.H{"address": payer, "chainId": 8453}, 201)
	a.token = req("POST", "wallet/verify", signGlobalWallet(key, challenge), 200)["token"].(string)
	a.id = req("GET", "state", nil, 200)["id"].(string)
	membership := func(plan string, credits, used float64) gin.H {
		t.Helper()
		m := req("GET", "membership", nil, 200)
		if m["plan"] != plan || m["credits"] != credits || m["usedMicro"] != used || m["orders"] != nil || m["plans"] != nil {
			t.Fatalf("wrong global membership %v", m)
		}
		return m
	}
	if m := membership("free", 10, 0); m["paymentAvailable"] != true || len(m["offers"].([]any)) != 2 {
		t.Fatal(m)
	}
	create := func(s *payment.Engine, id, plan string) payment.Web3Order {
		t.Helper()
		o, err := s.Create(a.ctx, a.id, id, plan, payer)
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	age := func(order payment.Web3Order) {
		t.Helper()
		if _, err := a.admin.Exec(a.ctx, fixture.GlobalReaderPrepareOldOrder, order.ID); err != nil {
			t.Fatal(err)
		}
	}
	submit := func(s *payment.Engine, order payment.Web3Order, hash string) {
		t.Helper()
		if err := s.Submit(a.ctx, a.id, order.ID, hash); err != nil {
			t.Fatal(err)
		}
		if worked, err := s.CheckNext(a.ctx); err != nil || !worked {
			t.Fatalf("check %t %v", worked, err)
		}
	}
	if _, err := engine.Order(a.ctx, eventID(), eventID()); err != payment.ErrNotFound {
		t.Fatal(err)
	}
	mainRequest := eventID()
	main := create(engine, mainRequest, "pro")
	if main.Chain != 8453 || main.Credits != 625 || main.Amount != "5000000" || main.TermHours != 720 {
		t.Fatal(main)
	}
	if _, err := engine.Create(a.ctx, a.id, eventID(), "plus", payer); err != payment.ErrConflict {
		t.Fatal(err)
	}
	t.Setenv("WEB3_PRO_USD_MINOR", "700")
	retry := create(payment.New(a.db), mainRequest, "pro")
	if retry.ID != main.ID || retry.FiatMinor != main.FiatMinor {
		t.Fatal(retry)
	}
	if _, err := engine.Create(a.ctx, a.id, mainRequest, "plus", payer); err != payment.ErrConflict {
		t.Fatal(err)
	}
	age(main)
	mainHash := "0x" + strings.Repeat("a", 64)
	payments[mainHash] = 5_000_000
	submit(engine, main, mainHash)
	if err := engine.Submit(a.ctx, a.id, main.ID, mainHash); err != nil {
		t.Fatal(err)
	}
	main, err := engine.Order(a.ctx, a.id, main.ID)
	if err != nil || main.Starts == nil || main.Ends.Sub(*main.Starts) != 720*time.Hour || !strings.Contains(string(main.Attempts), `"verified"`) {
		t.Fatalf("verified order: %+v %v", main, err)
	}
	membership("pro", 625, 0)
	if state := req("GET", "state", nil, 200); state["shelfLimit"] != float64(2000) {
		t.Fatal(state)
	}
	global := account.WithGlobal(a.ctx, false)
	if err := pgx.BeginFunc(global, a.db, func(tx pgx.Tx) error {
		period, err := readerquota.CreditPeriod(global, tx, a.id)
		if err != nil {
			return err
		}
		if !period.Equal(*main.Starts) {
			return fmt.Errorf("period %s differs from %s", period, *main.Starts)
		}
		_, err = tx.Exec(global, fixture.GlobalReaderUsage, a.id, period)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	membership("pro", 625, 1_000_000)
	domestic := a.request(t, "GET", "membership", nil, 200, false)
	if domestic["plan"] != "free" || domestic["usedMicro"] != float64(0) || domestic["plans"] == nil {
		t.Fatal(domestic)
	}
	replay := create(engine, eventID(), "pro")
	age(replay)
	submit(engine, replay, mainHash)
	replay, err = engine.Order(a.ctx, a.id, replay.ID)
	if err != nil || replay.Starts != nil || !strings.Contains(string(replay.Attempts), `"review"`) {
		t.Fatalf("replay %+v %v", replay, err)
	}
	renew := create(engine, eventID(), "plus")
	age(renew)
	renewHash := "0x" + strings.Repeat("b", 64)
	payments[renewHash] = 2_000_000
	submit(engine, renew, renewHash)
	renew, err = engine.Order(a.ctx, a.id, renew.ID)
	if err != nil || renew.Starts == nil || !renew.Starts.Equal(*main.Ends) {
		t.Fatalf("renewal %+v %v", renew, err)
	}

	t.Setenv("WEB3_MEMBERSHIP_MODE", "")
	t.Setenv("WALLET_CHAIN_ID", "84532")
	t.Setenv("WALLET_RPC_URL", "https://sepolia.example.test")
	t.Setenv("WALLET_RPC_FALLBACK_URL", "")
	testEngine := payment.New(a.db)
	testOrder := create(testEngine, eventID(), "plus")
	age(testOrder)
	submit(testEngine, testOrder, renewHash)
	var count int
	var start, end *time.Time
	if err := a.admin.QueryRow(a.ctx, fixture.GlobalReaderGrantCount, a.id, 84532).Scan(&count, &start, &end); err != nil || count != 1 || end.Sub(*start) != 720*time.Hour {
		t.Fatalf("Sepolia ledger count=%d start=%v end=%v err=%v", count, start, end, err)
	}
	if start != nil && start.Equal(*main.Starts) {
		t.Fatal("Sepolia shared the mainnet period key")
	}
	a.router = legacyGlobalTestRouter()
	Routes(a.router, a.db)
	membership("pro", 625, 1_000_000)

	t.Setenv("WEB3_MEMBERSHIP_MODE", "sepolia-sandbox")
	a.router = legacyGlobalTestRouter()
	Routes(a.router, a.db)
	membership("plus", 125, 0)
	sandbox := account.WithGlobal(a.ctx, true)
	if err := pgx.BeginFunc(sandbox, a.db, func(tx pgx.Tx) error {
		period, err := readerquota.CreditPeriod(sandbox, tx, a.id)
		if err != nil {
			return err
		}
		if !period.Equal(*start) {
			return fmt.Errorf("wrong Sepolia usage period %s, want %s", period, *start)
		}
		_, err = tx.Exec(sandbox, fixture.GlobalReaderUsage, a.id, period)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	membership("plus", 125, 1_000_000)
	for _, forbidden := range []struct{ query, id string }{
		{fixture.GlobalReaderTryReprice, main.ID}, {fixture.GlobalReaderTryAdminPlan, a.id}, {fixture.GlobalReaderTryDeleteGrant, main.ID},
	} {
		_, err := a.db.Exec(a.ctx, forbidden.query, forbidden.id)
		var pgerr *pgconn.PgError
		if !errors.As(err, &pgerr) || pgerr.Code != "42501" {
			t.Fatalf("expected insufficient privilege, got %v", err)
		}
	}

	t.Setenv("WALLET_CHAIN_ID", "8453")
	t.Setenv("WALLET_RPC_URL", "https://broken.example.test")
	t.Setenv("WALLET_RPC_FALLBACK_URL", "https://mainnet.example.test")
	a.router = legacyGlobalTestRouter()
	Routes(a.router, a.db)
	a.token, a.id = "", ""
	key, payer = globalWalletKey(t)
	challenge = req("POST", "wallet/challenge", gin.H{"address": payer, "chainId": 8453}, 201)
	a.token = req("POST", "wallet/verify", signGlobalWallet(key, challenge), 200)["token"].(string)
	a.id = req("GET", "state", nil, 200)["id"].(string)
	proExpiry := time.Now().Add(20 * 24 * time.Hour).Truncate(time.Second)
	if _, err := a.admin.Exec(a.ctx, readerqueries.SetReaderPlan, a.id, "pro", proExpiry); err != nil {
		t.Fatal(err)
	}
	membership("pro", 625, 0)
	plus := create(engine, eventID(), "plus")
	age(plus)
	plusHash := "0x" + strings.Repeat("e", 64)
	payments[plusHash] = 2_000_000
	submit(engine, plus, plusHash)
	plus, err = engine.Order(a.ctx, a.id, plus.ID)
	if err != nil || plus.Starts == nil || !plus.Starts.Equal(proExpiry) || plus.Ends == nil || plus.Ends.Sub(*plus.Starts) != 720*time.Hour {
		t.Fatalf("Plus order should start at assigned Pro expiry %s and last 720 hours: %+v %v", proExpiry, plus, err)
	}
	membership("pro", 625, 0)
}
