package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"folio.local/apps/api/internal/config"
	"folio.local/apps/api/internal/handler/reader"
	"folio.local/apps/api/internal/observability"
	"folio.local/apps/api/internal/repository/database"
	"folio.local/apps/api/internal/router"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/modelusage"
)

func run() error {
	logger, closeLog, err := observability.NewLogger("api")
	if err != nil {
		return err
	}
	defer closeLog()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := database.Open(ctx)
	if err != nil {
		return err
	}
	defer db.Close()
	var executor reader.TurnExecutor
	model, err := aiprovider.CompanionConfig()
	if err == nil {
		model.Purpose = "content"
		model.Record = func(ctx context.Context, event modelusage.Event) error {
			return modelusage.Save(ctx, db, event)
		}
		executor = reader.NewExplorationExecutor(model)
	} else if !errors.Is(err, aiprovider.ErrStreamNotConfigured) {
		return err
	}
	cleanup, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	runtime := reader.NewExplorationRuntime(db, reader.ExplorationSlots(), executor)
	runtimeDone := make(chan struct{})
	go func() {
		defer close(runtimeDone)
		runtime.Run(cleanup)
	}()
	defer func() {
		stop()
		<-runtimeDone
	}()
	cfg := config.LoadAPI()
	server := &http.Server{Addr: net.JoinHostPort(cfg.Host, cfg.Port), Handler: router.New(db, logger, runtime)}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	select {
	case err := <-done:
		return err
	case <-cleanup.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			return err
		}
		err := <-done
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}
func migrateOnly() error {
	_, verifyOnly := config.Database()
	if verifyOnly {
		return errors.New("migration requires KNOWLEDGE_VERIFY_SCHEMA_ONLY=false")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	db, err := database.Open(ctx)
	if err != nil {
		return err
	}
	db.Close()
	return nil
}

func main() {
	migrate := flag.Bool("migrate-only", false, "apply reader schema migrations and exit")
	flag.Parse()
	if *migrate {
		if err := migrateOnly(); err != nil {
			log.Fatal(err)
		}
		return
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
