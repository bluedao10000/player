package main

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"folio.local/apps/api/internal/netroute"
)

type proxyConfig struct {
	listenAddr  string
	authToken   string
	allowIPs    map[string]bool
	allowPorts  map[string]bool
	allowLoopOK bool // tests only
}

func main() {
	token := strings.TrimSpace(os.Getenv("PROXY_AUTH_TOKEN"))
	if len(token) < 16 {
		log.Fatal("PROXY_AUTH_TOKEN must be at least 16 characters")
	}
	listenAddr := strings.TrimSpace(os.Getenv("PROXY_LISTEN_ADDR"))
	if listenAddr == "" {
		listenAddr = "127.0.0.1:25238"
	}
	cfg := proxyConfig{
		listenAddr: listenAddr,
		authToken:  token,
		allowIPs:   parseSet(os.Getenv("PROXY_ALLOW_IPS")),
		allowPorts: parseSet(os.Getenv("PROXY_ALLOW_PORTS")),
	}
	if len(cfg.allowPorts) == 0 {
		cfg.allowPorts = map[string]bool{"80": true, "443": true}
	}

	srv := &http.Server{
		Addr:              cfg.listenAddr,
		Handler:           newProxyHandler(cfg),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	log.Printf("folio egress-proxy listening on %s (allowIPs=%d)", cfg.listenAddr, len(cfg.allowIPs))
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("egress-proxy failed: %v", err)
	}
}

func parseSet(raw string) map[string]bool {
	out := map[string]bool{}
	for _, item := range strings.Split(raw, ",") {
		item = strings.TrimSpace(item)
		if item != "" {
			out[item] = true
		}
	}
	return out
}

func newProxyHandler(cfg proxyConfig) http.Handler {
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return dialValidated(ctx, dialer, addr, cfg)
		},
		MaxIdleConns:          64,
		IdleConnTimeout:       60 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/healthz" && r.URL.Host == "" {
			if !sourceAllowed(r.RemoteAddr, cfg.allowIPs) {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("ok\n"))
			return
		}
		if !sourceAllowed(r.RemoteAddr, cfg.allowIPs) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if !authorized(r.Header.Get("Proxy-Authorization"), cfg.authToken) {
			w.Header().Set("Proxy-Authenticate", `Basic realm="folio-egress-proxy"`)
			http.Error(w, "proxy authentication required", http.StatusProxyAuthRequired)
			return
		}
		if r.Method == http.MethodConnect {
			handleConnect(w, r, dialer, cfg)
			return
		}
		handleHTTP(w, r, transport)
	})
}

func sourceAllowed(remoteAddr string, allow map[string]bool) bool {
	if len(allow) == 0 {
		return true
	}
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	return allow[host]
}

func authorized(header, secret string) bool {
	header = strings.TrimSpace(header)
	if header == "" || secret == "" {
		return false
	}
	var candidate string
	switch {
	case strings.HasPrefix(header, "Basic "):
		raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(strings.TrimPrefix(header, "Basic ")))
		if err != nil {
			return false
		}
		decoded := string(raw)
		if _, pass, ok := strings.Cut(decoded, ":"); ok {
			candidate = pass
		} else {
			candidate = decoded
		}
	case strings.HasPrefix(header, "Bearer "):
		candidate = strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
	default:
		return false
	}
	return len(candidate) == len(secret) && subtle.ConstantTimeCompare([]byte(candidate), []byte(secret)) == 1
}

func dialValidated(ctx context.Context, dialer *net.Dialer, address string, cfg proxyConfig) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || host == "" || port == "" {
		return nil, errors.New("invalid target address")
	}
	if len(cfg.allowPorts) > 0 && !cfg.allowPorts[port] {
		return nil, errors.New("target port not permitted")
	}
	if addr, parseErr := netip.ParseAddr(host); parseErr == nil {
		if !cfg.allowLoopOK && !netroute.IsPublicIP(addr) {
			return nil, errors.New("target IP not permitted")
		}
		return dialer.DialContext(ctx, "tcp", net.JoinHostPort(addr.String(), port))
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil || len(ips) == 0 {
		return nil, errors.New("target resolution failed")
	}
	var allowed []netip.Addr
	for _, ipAddr := range ips {
		addr, ok := netip.AddrFromSlice(ipAddr.IP)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		if !cfg.allowLoopOK && !netroute.IsPublicIP(addr) {
			return nil, errors.New("target resolved to non-public IP")
		}
		allowed = append(allowed, addr)
	}
	if len(allowed) == 0 {
		return nil, errors.New("no routable target IP")
	}
	var lastErr error
	for _, addr := range allowed {
		conn, dialErr := dialer.DialContext(ctx, "tcp", net.JoinHostPort(addr.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, lastErr
}

func handleConnect(w http.ResponseWriter, r *http.Request, dialer *net.Dialer, cfg proxyConfig) {
	upstream, err := dialValidated(r.Context(), dialer, r.Host, cfg)
	if err != nil {
		http.Error(w, "bad gateway: "+err.Error(), http.StatusBadGateway)
		return
	}
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		_ = upstream.Close()
		http.Error(w, "hijacking unavailable", http.StatusInternalServerError)
		return
	}
	client, buf, err := hijacker.Hijack()
	if err != nil {
		_ = upstream.Close()
		return
	}
	if _, err := client.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
		_ = client.Close()
		_ = upstream.Close()
		return
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		var reader io.Reader = client
		if buf != nil && buf.Reader.Buffered() > 0 {
			reader = io.MultiReader(buf.Reader, client)
		}
		_, _ = io.Copy(upstream, reader)
		closeWrite(upstream)
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(client, upstream)
		closeWrite(client)
	}()
	wg.Wait()
	_ = upstream.Close()
	_ = client.Close()
}

func closeWrite(c net.Conn) {
	if cw, ok := c.(interface{ CloseWrite() error }); ok {
		_ = cw.CloseWrite()
	}
}

var hopHeaders = []string{
	"Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization",
	"Proxy-Connection", "Te", "Trailer", "Transfer-Encoding", "Upgrade",
}

func handleHTTP(w http.ResponseWriter, r *http.Request, transport *http.Transport) {
	if r.URL.Scheme != "http" && r.URL.Scheme != "https" {
		http.Error(w, "unsupported scheme", http.StatusBadRequest)
		return
	}
	outReq := r.Clone(r.Context())
	outReq.RequestURI = ""
	for _, h := range hopHeaders {
		outReq.Header.Del(h)
	}
	resp, err := transport.RoundTrip(outReq)
	if err != nil {
		http.Error(w, "bad gateway: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	for _, h := range hopHeaders {
		resp.Header.Del(h)
	}
	dst := w.Header()
	for k, vals := range resp.Header {
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}
