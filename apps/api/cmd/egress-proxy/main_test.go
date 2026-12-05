package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestEgressProxyAuthAndConnect(t *testing.T) {
	const secret = "test-egress-proxy-secret-token-1234"
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("hello-overseas"))
	}))
	defer target.Close()

	targetURL, _ := url.Parse(target.URL)
	cfg := proxyConfig{
		authToken:   secret,
		allowIPs:    map[string]bool{"127.0.0.1": true, "::1": true},
		allowPorts:  map[string]bool{targetURL.Port(): true, "443": true},
		allowLoopOK: true,
	}
	proxySrv := httptest.NewServer(newProxyHandler(cfg))
	defer proxySrv.Close()

	// Unauthenticated request must fail with 407.
	unauthProxy, _ := url.Parse(proxySrv.URL)
	unauthTransport := target.Client().Transport.(*http.Transport).Clone()
	unauthTransport.Proxy = http.ProxyURL(unauthProxy)
	if _, err := (&http.Client{Transport: unauthTransport}).Get(target.URL); err == nil {
		t.Fatal("expected unauthenticated proxy request to fail")
	}

	// Authenticated CONNECT request must succeed.
	authProxy, _ := url.Parse(proxySrv.URL)
	authProxy.User = url.UserPassword("folio", secret)
	authTransport := target.Client().Transport.(*http.Transport).Clone()
	authTransport.Proxy = http.ProxyURL(authProxy)
	resp, err := (&http.Client{Transport: authTransport}).Get(target.URL)
	if err != nil {
		t.Fatalf("authenticated proxy GET failed: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(body) != "hello-overseas" {
		t.Fatalf("unexpected response: %d %q", resp.StatusCode, string(body))
	}
}

func TestEgressProxyBlocksPrivateTargets(t *testing.T) {
	const secret = "test-egress-proxy-secret-token-1234"
	cfg := proxyConfig{
		authToken:  secret,
		allowIPs:   map[string]bool{"127.0.0.1": true, "::1": true},
		allowPorts: map[string]bool{"80": true, "443": true},
	}
	proxySrv := httptest.NewServer(newProxyHandler(cfg))
	defer proxySrv.Close()

	authProxy, _ := url.Parse(proxySrv.URL)
	authProxy.User = url.UserPassword("folio", secret)
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(authProxy)}}
	resp, err := client.Get("http://127.0.0.1:80/secret")
	if err == nil {
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), "not permitted") {
			t.Fatalf("expected SSRF block 502, got %d %q", resp.StatusCode, string(body))
		}
	}
}
