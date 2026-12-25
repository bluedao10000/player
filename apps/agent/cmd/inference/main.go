// Command inference runs the private Guangzhou gateway. It has no database
// credentials and accepts plaintext only on an explicit loopback interface.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"syscall"
	"time"

	"folio.local/apps/agent/gateway"
	"folio.local/apps/agent/inference"
)

func bind(addr, cert, key string) (string, error) {
	if addr == "" {
		addr = "127.0.0.1:4326"
	}
	a, err := netip.ParseAddrPort(addr)
	if err != nil || !gateway.PrivateAddress(a.Addr()) || a.Port() == 0 {
		return "", errors.New("FOLIO_AGENT_LISTEN must be a private IP and port")
	}
	if (cert == "") != (key == "") || cert == "" && !a.Addr().IsLoopback() {
		return "", errors.New("configure FOLIO_AGENT_TLS_CERT and FOLIO_AGENT_TLS_KEY for non-loopback inference")
	}
	return addr, nil
}

func run() error {
	cert, key := os.Getenv("FOLIO_AGENT_TLS_CERT"), os.Getenv("FOLIO_AGENT_TLS_KEY")
	addr, err := bind(os.Getenv("FOLIO_AGENT_LISTEN"), cert, key)
	if err != nil {
		return err
	}
	handler, err := inference.New()
	if err != nil {
		return err
	}
	srv := http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12}}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	done := make(chan error, 1)
	go func() {
		if cert != "" {
			done <- srv.ListenAndServeTLS(cert, key)
		} else {
			done <- srv.ListenAndServe()
		}
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdown); err != nil {
			_ = srv.Close()
			return err
		}
		return nil
	}
}
func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
