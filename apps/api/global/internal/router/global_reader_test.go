package router

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"folio.local/apps/api/global/internal/testsupport"
	sqltest "folio.local/apps/api/global/internal/testsupport/fixtures"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"go.uber.org/zap"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/crypto/sha3"
)

func TestGlobalReaderDisablesDomesticEndpoints(t *testing.T) {
	t.Setenv("FOLIO_MARKET", "global")
	api := New(nil, zap.NewNop())
	for _, path := range []string{
		"/api/v1/reader/code",
		"/api/v1/reader/wechat/start",
		"/api/v1/reader/native/store/notifications",
		"/api/billing/alipay/notify",
	} {
		res := httptest.NewRecorder()
		api.ServeHTTP(res, httptest.NewRequest(http.MethodPost, path, nil))
		if res.Code != http.StatusNotFound {
			t.Fatalf("%s returned %d", path, res.Code)
		}
	}
}

func TestGlobalReaderEmailCodeAndSession(t *testing.T) {
	t.Setenv("FOLIO_MARKET", "global")
	db := testsupport.Database(t)
	api := New(db, zap.NewNop())
	hash, err := bcrypt.GenerateFromPassword([]byte("123456"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(context.Background(), sqltest.SeedEmailCode, hash, "0 sec", 0); err != nil {
		t.Fatal(err)
	}

	call := func(method, path, payload, token, id string, want int) map[string]string {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1/global-reader/"+path, strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Reader-ID", id)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s returned %d, want %d", path, res.Code, want)
		}
		if want != http.StatusOK {
			return nil
		}
		var body struct{ ID, Token string }
		if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return map[string]string{"id": body.ID, "token": body.Token}
	}

	const payload = `{"email":"Test@example.org","code":"123456"}`
	token := call(http.MethodPost, "verify", payload, "", "", 200)["token"]
	if token == "" {
		t.Fatal("missing reader session token")
	}
	call(http.MethodPost, "verify", payload, "", "", 400)
	id := call(http.MethodGet, "session", "", token, "", 200)["id"]
	if id == "" {
		t.Fatal("missing reader identity")
	}
	call(http.MethodPost, "logout", "", token, "wrong-reader", 409)
	call(http.MethodPost, "logout", "", token, id, 204)
	call(http.MethodGet, "session", "", token, "", 401)
}

func TestGlobalWalletChallengeAndReader(t *testing.T) {
	t.Setenv("FOLIO_MARKET", "global")
	t.Setenv("SITE_URL", "https://global.example.test")
	t.Setenv("WALLET_CHAIN_ID", "84532")
	db := testsupport.Database(t)
	api := New(db, zap.NewNop())

	key, err := secp256k1.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	hash := sha3.NewLegacyKeccak256()
	_, _ = hash.Write(key.PubKey().SerializeUncompressed()[1:])
	address := "0x" + hex.EncodeToString(hash.Sum(nil)[12:])
	sign := func(message string) string {
		hash.Reset()
		_, _ = fmt.Fprintf(hash, "\x19Ethereum Signed Message:\n%d%s", len(message), message)
		compact := ecdsa.SignCompact(key, hash.Sum(nil), false)
		return "0x" + hex.EncodeToString(append(compact[1:], compact[0]))
	}
	call := func(method, path, payload, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/global-reader/"+path, strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		return res
	}
	read := func(res *httptest.ResponseRecorder, want int) map[string]string {
		t.Helper()
		if res.Code != want {
			t.Fatalf("wallet response %d, want %d: %s", res.Code, want, res.Body)
		}
		var out struct{ ID, Token, Nonce, Message string }
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil && want != 400 {
			t.Fatal(err)
		}
		return map[string]string{"id": out.ID, "token": out.Token, "nonce": out.Nonce, "message": out.Message}
	}
	challenge := func(chain int) *httptest.ResponseRecorder {
		return call("POST", "wallet/challenge", fmt.Sprintf(`{"address":%q,"chainId":%d}`, address, chain), "")
	}
	verify := func(nonce, signature string) *httptest.ResponseRecorder {
		return call("POST", "wallet/verify", fmt.Sprintf(`{"nonce":%q,"signature":%q}`, nonce, signature), "")
	}

	read(challenge(1), 400)
	first := read(challenge(84532), 201)
	if !strings.HasPrefix(first["message"], "global.example.test wants you to sign in") ||
		!strings.Contains(first["message"], "\nChain ID: 84532\n") {
		t.Fatalf("unexpected challenge: %s", first["message"])
	}
	read(verify(first["nonce"], sign(strings.ReplaceAll(first["message"], "global.example.test", "other.example.test"))), 400)
	read(verify(first["nonce"], sign(strings.ReplaceAll(first["message"], "84532", "1"))), 400)

	sig := sign(first["message"])
	var results [2]*httptest.ResponseRecorder
	var wg sync.WaitGroup
	for i := range results {
		wg.Go(func() { results[i] = verify(first["nonce"], sig) })
	}
	wg.Wait()
	if results[0].Code == 400 {
		results[0], results[1] = results[1], results[0]
	}
	token := read(results[0], 200)["token"]
	read(results[1], 400)
	owner := read(call("GET", "session", "", token), 200)["id"]
	if owner == "" {
		t.Fatal("wallet sign-in did not establish a reader")
	}

	second := read(challenge(84532), 201)
	token = read(verify(second["nonce"], sign(second["message"])), 200)["token"]
	if read(call("GET", "session", "", token), 200)["id"] != owner {
		t.Fatal("same wallet acquired another Reader UUID")
	}

	expired := read(challenge(84532), 201)
	_, err = db.Exec(context.Background(),
		sqltest.ExpireTestWalletChallenge,
		expired["nonce"])
	if err != nil {
		t.Fatal(err)
	}
	read(verify(expired["nonce"], sign(expired["message"])), 400)

	manage := func(path, payload, session string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/global-reader/wallet/"+path, strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+session)
		req.Header.Set("X-Reader-ID", owner)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s returned %d, want %d: %s", path, res.Code, want, res.Body)
		}
		return res
	}
	originalWallet := fmt.Sprintf(`{"address":%q}`, address)
	manage("unlink", originalWallet, token, 409)
	previousToken := token
	key, err = secp256k1.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	hash.Reset()
	_, _ = hash.Write(key.PubKey().SerializeUncompressed()[1:])
	secondWallet := "0x" + hex.EncodeToString(hash.Sum(nil)[12:])
	link := read(manage("link/challenge", fmt.Sprintf(`{"address":%q,"chainId":84532}`, secondWallet), token, 201), 201)
	proof := sign(link["message"])
	read(verify(link["nonce"], proof), 400)
	linkBody := fmt.Sprintf(`{"nonce":%q,"signature":%q}`, link["nonce"], proof)
	manage("link/verify", linkBody, token, 204)
	manage("link/verify", linkBody, token, 400)
	address = secondWallet
	linked := read(challenge(84532), 201)
	token = read(verify(linked["nonce"], sign(linked["message"])), 200)["token"]
	if read(call("GET", "session", "", token), 200)["id"] != owner {
		t.Fatal("linked wallet did not sign into the original reader")
	}
	manage("unlink", originalWallet, token, 204)
	if response := call("GET", "session", "", previousToken); response.Code != 401 {
		t.Fatalf("unlink left the previous session active: %d", response.Code)
	}
}
