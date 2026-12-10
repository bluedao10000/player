package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	appconfig "anime-agent/api/internal/config"
	"anime-agent/api/internal/handler/workbench"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	agent, err := appconfig.LoadWorkbenchAgent()
	if err != nil {
		return err
	}
	addr, err := netip.ParseAddrPort(os.Getenv("WORKBENCH_LISTEN"))
	if err != nil || !addr.Addr().Is4() || !addr.Addr().IsPrivate() || addr.Port() == 0 {
		return errors.New("WORKBENCH_LISTEN must be a private IPv4 address and port")
	}
	lan, err := netip.ParsePrefix(os.Getenv("WORKBENCH_LAN"))
	if err != nil || !lan.Contains(addr.Addr()) || lan.Bits() < 24 {
		return errors.New("WORKBENCH_LAN must contain the listening address and be /24 or narrower")
	}

	operator := os.Getenv("WORKBENCH_OPERATOR")
	hash := []byte(os.Getenv("WORKBENCH_PASSWORD_HASH"))
	if _, err := bcrypt.Cost(hash); err != nil || operator == "" {
		return errors.New("WORKBENCH_OPERATOR and a bcrypt WORKBENCH_PASSWORD_HASH are required")
	}
	auth := newWorkbenchAuth(operator, hash)

	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil || config.ConnConfig.User == "" || config.ConnConfig.Database == "" || !strings.HasPrefix(config.ConnConfig.Host, "/") || len(config.ConnConfig.Fallbacks) != 0 {
		return errors.New("DATABASE_URL must specify the workbench database and a single Unix socket")
	}
	config.MaxConns = 6
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not initialize the workbench database pool")
	}
	defer db.Close()
	if err := db.Ping(ctx); err != nil {
		return fmt.Errorf("workbench database ping failed: %w", err)
	}

	gin.SetMode(gin.ReleaseMode)
	api := gin.New()
	workbench.RoutesWithAgent(api, db, func(string) string { return operator }, agent)
	mux := http.NewServeMux()
	mux.Handle("/api/v1/", api)
	mux.HandleFunc("/api/", http.NotFound)
	mux.Handle("/", http.FileServer(http.Dir("/site")))

	// Never let a forwarded header supply the client IP or override the site origin.
	origin := "https://" + addr.String()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		// Chromium sends Origin: null on same-origin form submissions under no-referrer.
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		peer, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil || !lan.Contains(peer.Addr().Unmap()) || r.Host != addr.String() {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if requestOrigin := r.Header.Get("Origin"); (requestOrigin != "" && requestOrigin != origin) ||
			(strings.HasPrefix(r.URL.Path, "/api/") && r.Header.Get("Sec-Fetch-Site") != "" && r.Header.Get("Sec-Fetch-Site") != "same-origin" && r.Header.Get("Sec-Fetch-Site") != "none") {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead &&
			(r.Header.Get("Origin") != origin || r.Method != http.MethodPost) {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		auth.serve(w, r, peer.Addr().Unmap(), mux)
	})
	server := &http.Server{
		Addr:              addr.String(),
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       60 * time.Second,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
	}
	log.Printf("Serving workbench on %s", addr)
	return server.ListenAndServeTLS("/tls/tls.crt", "/tls/tls.key")
}
