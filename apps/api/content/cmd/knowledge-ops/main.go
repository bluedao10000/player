package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"folio.local/apps/api/content/internal/handler/admin"
	"github.com/jackc/pgx/v5/pgxpool"
)

func run() error {
	dsn := os.Getenv("CONTENT_PUBLISH_DATABASE_URL")
	if dsn == "" {
		return errors.New("set CONTENT_PUBLISH_DATABASE_URL")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return errors.New("invalid CONTENT_PUBLISH_DATABASE_URL")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not configure the Knowledge Ops database")
	}
	defer db.Close()
	handler, err := admin.Handler(db, os.Getenv("KNOWLEDGE_DISCOVERY_TOKEN"), os.Getenv("KNOWLEDGE_EDITOR_TOKEN"))
	if err != nil {
		return err
	}
	addr := os.Getenv("KNOWLEDGE_OPS_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:4325"
	}
	server := &http.Server{
		Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 20 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 30 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}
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
