package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"folio.local/apps/api/content/internal/handler/content"
	"github.com/jackc/pgx/v5/pgxpool"
)

func run() error {
	args := os.Args[1:]
	service := len(args) == 0
	key := "CONTENT_DATABASE_URL"
	if !service {
		if args[0] == "--help" || args[0] == "help" || args[0] == "-h" {
			fmt.Fprintln(os.Stdout, editorUsage)
			return nil
		}
		if args[0] == "voice-samples" {
			return voiceSamples(args[1:], os.Stdin, os.Stdout)
		}
		key = "CONTENT_PUBLISH_DATABASE_URL"
	}
	dsn := os.Getenv(key)
	if dsn == "" {
		return fmt.Errorf("set %s", key)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return fmt.Errorf("invalid %s", key)
	}
	if service {
		config.ConnConfig.RuntimeParams["default_transaction_read_only"] = "on"
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return err
	}
	defer db.Close()
	if !service {
		return edit(ctx, db, args, os.Stdin, os.Stdout)
	}
	return serve(ctx, db)
}

func serve(ctx context.Context, db *pgxpool.Pool) error {
	addr := os.Getenv("CONTENT_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:4324"
	}
	server := &http.Server{Addr: addr, Handler: content.Handler(db, strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN"))), ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 15 * time.Second}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		deadline, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(deadline)
	}
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
