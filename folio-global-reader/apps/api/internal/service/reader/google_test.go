package reader

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/oauth2"
)

func TestGoogleOIDC(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	const client, secret, nonce, proof, challenge = "client", "secret", "test-nonce", "server-pkce-verifier", "ktdNBSP4d6N-NFVXBbRh8HYMs_FkHIkCNjheA2St9dk"
	const callback = "https://www.reader.example.test/api/auth/google/callback"
	var issuer string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		reply := func(body any) { _ = json.NewEncoder(w).Encode(body) }
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			reply(map[string]any{"issuer": issuer, "authorization_endpoint": issuer + "/consent", "token_endpoint": issuer + "/token",
				"jwks_uri": issuer + "/keys", "userinfo_endpoint": issuer + "/userinfo", "id_token_signing_alg_values_supported": []string{"RS256"}})
		case "/keys":
			encode := base64.RawURLEncoding.EncodeToString
			reply(map[string]any{"keys": []map[string]string{{"kid": "key", "kty": "RSA", "alg": "RS256",
				"n": encode(key.PublicKey.N.Bytes()), "e": encode(big.NewInt(int64(key.PublicKey.E)).Bytes())}}})
		case "/token":
			if r.FormValue("client_id") != client || r.FormValue("client_secret") != secret || r.FormValue("redirect_uri") != callback ||
				r.FormValue("code_verifier") != proof || r.FormValue("grant_type") != "authorization_code" {
				w.WriteHeader(400)
				reply(map[string]string{"error": "invalid_grant"})
				return
			}
			mode := r.FormValue("code")
			claims := jwt.MapClaims{"iss": issuer, "aud": client, "sub": "sub", "iat": time.Now().Unix(),
				"exp": time.Now().Add(time.Minute).Unix(), "nonce": nonce, "email": "Test@Gmail.com", "email_verified": true}
			switch mode {
			case "workspace":
				claims["email"], claims["hd"] = "user@example.test", "example.test"
			case "nonce":
				claims["nonce"] = "different"
			case "issuer":
				claims["iss"] = issuer + "/invalid"
			case "aud":
				claims["aud"] = "elsewhere"
			case "azp":
				claims["azp"] = "elsewhere"
			case "no-azp":
				claims["aud"] = []string{client, "other"}
			case "expired":
				claims["exp"] = time.Now().Add(-time.Minute).Unix()
			case "unverified":
				claims["email_verified"] = false
			case "unverified-string":
				claims["email_verified"] = "true"
			case "userinfo", "userinfo-wrong-sub", "userinfo-wrong-email":
				delete(claims, "email_verified")
			}
			token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
			token.Header["kid"] = "key"
			signed, err := token.SignedString(key)
			if err != nil {
				t.Error(err)
				return
			}
			if mode == "bad-signature" {
				signed += "invalid"
			}
			reply(map[string]string{"access_token": mode, "token_type": "Bearer", "id_token": signed})
		case "/userinfo":
			sub, email := "sub", "Test@Gmail.com"
			switch r.Header.Get("Authorization") {
			case "Bearer userinfo-wrong-sub":
				sub = "other"
			case "Bearer userinfo-wrong-email":
				email = "somebody@gmail.com"
			case "Bearer userinfo":
			default:
				t.Error("unexpected UserInfo access")
			}
			reply(map[string]any{"sub": sub, "email": email, "email_verified": true})
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	issuer = server.URL
	google := Google{issuer: issuer, client: server.Client(), oauth: oauth2.Config{ClientID: client, ClientSecret: secret,
		RedirectURL: callback, Scopes: []string{"openid", "email"},
		Endpoint: oauth2.Endpoint{AuthURL: issuer + "/consent", TokenURL: issuer + "/token", AuthStyle: oauth2.AuthStyleInParams}}}
	start, err := url.Parse(google.AuthorizationURL("state", nonce, proof))
	if err != nil {
		t.Fatal(err)
	}
	values := start.Query()
	if start.Path != "/consent" || values.Get("redirect_uri") != callback || values.Get("client_id") != client ||
		values.Get("state") != "state" || values.Get("response_type") != "code" || values.Get("scope") != "openid email" ||
		values.Get("nonce") != nonce || values.Get("code_challenge_method") != "S256" || values.Get("code_challenge") != challenge {
		t.Fatalf("incorrect authorization request: %s", start)
	}
	for _, mode := range []string{"ok", "userinfo", "workspace", "nonce", "issuer", "aud", "azp", "no-azp", "expired", "unverified",
		"unverified-string", "userinfo-wrong-sub", "userinfo-wrong-email", "bad-signature", "bad-pkce"} {
		t.Run(mode, func(t *testing.T) {
			verifier := proof
			if mode == "bad-pkce" {
				verifier = "bad-verifier"
			}
			identity, err := google.Exchange(context.Background(), mode, nonce, verifier)
			if mode == "ok" || mode == "userinfo" || mode == "workspace" {
				want := "test@gmail.com"
				if mode == "workspace" {
					want = "user@example.test"
				}
				if err != nil || identity != (GoogleIdentity{Subject: "sub", Email: want, Authoritative: true}) {
					t.Fatalf("unexpected identity: %+v %v", identity, err)
				}
			} else if err == nil {
				t.Fatal("invalid provider response was accepted")
			}
		})
	}
}

func TestGoogleConfigurationRedirectURL(t *testing.T) {
	t.Setenv("GLOBAL_SITE_URL", "https://reader.example.test")
	t.Setenv("GOOGLE_CLIENT_ID", "client-id")
	t.Setenv("GOOGLE_CLIENT_SECRET", "client-secret")
	t.Setenv("GOOGLE_REDIRECT_URI", "")
	cfg := GoogleConfiguration()
	if cfg == nil || cfg.oauth.RedirectURL != "https://www.reader.example.test/api/auth/google/callback" {
		t.Fatalf("unexpected default redirect URL: %+v", cfg)
	}
	t.Setenv("GOOGLE_REDIRECT_URI", "https://reader.example.test/api/auth/google/callback")
	cfg = GoogleConfiguration()
	if cfg == nil || cfg.oauth.RedirectURL != "https://reader.example.test/api/auth/google/callback" {
		t.Fatalf("unexpected explicit apex redirect URL: %+v", cfg)
	}
	t.Setenv("GOOGLE_REDIRECT_URI", "https://evil.example.test/api/auth/google/callback")
	if GoogleConfiguration() != nil {
		t.Fatal("accepted foreign redirect host")
	}
	t.Setenv("GOOGLE_REDIRECT_URI", "https://www.reader.example.test/reader-auth/google/callback")
	if GoogleConfiguration() != nil {
		t.Fatal("accepted non-canonical callback path")
	}
}
