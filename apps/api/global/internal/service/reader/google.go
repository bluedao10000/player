package reader

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"folio.local/apps/api/global/internal/netroute"
)

const (
	googleIssuer        = "https://accounts.google.com"
	GoogleAuthorization = googleIssuer + "/o/oauth2/v2/auth"
	googleToken         = "https://oauth2.googleapis.com/token"
	googleCallbackPath  = "/api/auth/google/callback"
)

func googleRedirectURL(site *url.URL) string {
	if raw := strings.TrimSpace(os.Getenv("GOOGLE_REDIRECT_URI")); raw != "" {
		parsed, err := url.Parse(raw)
		if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.RawQuery != "" ||
			parsed.ForceQuery || strings.Contains(raw, "#") || parsed.EscapedPath() != googleCallbackPath {
			return ""
		}
		host := strings.TrimSuffix(strings.ToLower(parsed.Host), ":443")
		if host != site.Host && host != "www."+site.Host {
			return ""
		}
		return "https://" + host + googleCallbackPath
	}
	host := site.Host
	if !strings.HasPrefix(host, "www.") {
		host = "www." + host
	}
	return "https://" + host + googleCallbackPath
}

var errGoogleClaims = errors.New("invalid Google credentials")

type Google struct {
	oauth    oauth2.Config
	issuer   string
	client   *http.Client
	mu       sync.Mutex
	provider *oidc.Provider
	verifier *oidc.IDTokenVerifier
}

func GoogleConfiguration() *Google {
	site := GlobalOrigin()
	id, secret := os.Getenv("GOOGLE_CLIENT_ID"), os.Getenv("GOOGLE_CLIENT_SECRET")
	if site == nil || strings.TrimSpace(id) == "" || strings.TrimSpace(secret) == "" {
		return nil
	}
	redirect := googleRedirectURL(site)
	if redirect == "" {
		return nil
	}
	return &Google{
		issuer: googleIssuer,
		oauth: oauth2.Config{
			ClientID: id, ClientSecret: secret, RedirectURL: redirect,
			Scopes:   []string{"openid", "email"},
			Endpoint: oauth2.Endpoint{AuthURL: GoogleAuthorization, TokenURL: googleToken, AuthStyle: oauth2.AuthStyleInParams},
		},
		client: &http.Client{Timeout: 8 * time.Second, Transport: netroute.DefaultTransport(),
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
}

func (g *Google) AuthorizationURL(state, nonce, verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return g.oauth.AuthCodeURL(state, oauth2.SetAuthURLParam("nonce", nonce),
		oauth2.SetAuthURLParam("code_challenge", base64.RawURLEncoding.EncodeToString(sum[:])),
		oauth2.SetAuthURLParam("code_challenge_method", "S256"))
}

func (g *Google) discovery(ctx context.Context) (*oidc.Provider, *oidc.IDTokenVerifier, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.provider == nil {
		provider, err := oidc.NewProvider(ctx, g.issuer)
		if err != nil {
			return nil, nil, errGoogleClaims
		}
		g.provider = provider
		g.verifier = provider.VerifierContext(ctx, &oidc.Config{
			ClientID: g.oauth.ClientID, SupportedSigningAlgs: []string{oidc.RS256},
		})
	}
	return g.provider, g.verifier, nil
}

type GoogleIdentity struct {
	Subject, Email string
	Authoritative  bool
}

func (g *Google) Exchange(parent context.Context, code, nonce, verifier string) (GoogleIdentity, error) {
	ctx, cancel := context.WithTimeout(oidc.ClientContext(parent, g.client), 15*time.Second)
	defer cancel()
	provider, signature, err := g.discovery(ctx)
	if err != nil {
		return GoogleIdentity{}, err
	}
	token, err := g.oauth.Exchange(ctx, code, oauth2.VerifierOption(verifier))
	if err != nil {
		return GoogleIdentity{}, errGoogleClaims
	}
	raw, ok := token.Extra("id_token").(string)
	if !ok || raw == "" {
		return GoogleIdentity{}, errGoogleClaims
	}
	id, err := signature.Verify(ctx, raw)
	if err != nil || id.Nonce != nonce || id.Subject == "" || len(id.Subject) > 255 ||
		id.IssuedAt.IsZero() || id.IssuedAt.After(time.Now().Add(time.Minute)) ||
		id.IssuedAt.Before(time.Now().Add(-10*time.Minute)) {
		return GoogleIdentity{}, errGoogleClaims
	}
	var claims struct {
		AuthorizedParty *string `json:"azp"`
		Email           *string `json:"email"`
		Verified        *bool   `json:"email_verified"`
		HostedDomain    string  `json:"hd"`
	}
	if id.Claims(&claims) != nil ||
		(claims.AuthorizedParty != nil && *claims.AuthorizedParty != g.oauth.ClientID) ||
		(len(id.Audience) > 1 && claims.AuthorizedParty == nil) ||
		(claims.Verified != nil && !*claims.Verified) {
		return GoogleIdentity{}, errGoogleClaims
	}
	email := claims.Email
	if email == nil || claims.Verified == nil {
		user, err := provider.UserInfo(ctx, oauth2.StaticTokenSource(token))
		if err != nil || user.Subject != id.Subject {
			return GoogleIdentity{}, errGoogleClaims
		}
		var info struct {
			Email    string `json:"email"`
			Verified bool   `json:"email_verified"`
		}
		if user.Claims(&info) != nil || !info.Verified || (email != nil && !strings.EqualFold(*email, info.Email)) {
			return GoogleIdentity{}, errGoogleClaims
		}
		email = &info.Email
	}
	address := strings.ToLower(strings.TrimSpace(*email))
	_, domain, ok := strings.Cut(address, "@")
	authoritative := ok && (domain == "gmail.com" || (claims.HostedDomain != "" && claims.HostedDomain == strings.TrimSpace(claims.HostedDomain)))
	return GoogleIdentity{Subject: id.Subject, Email: address, Authoritative: authoritative}, nil
}
