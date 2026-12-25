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

	"folio.local/apps/api/content"
	"folio.local/apps/api/global"
	"folio.local/apps/api/internal/config"
	"folio.local/apps/api/internal/handler/reader"
	"folio.local/apps/api/internal/observability"
	"folio.local/apps/api/internal/repository/database"
	"folio.local/apps/api/internal/router"
	"folio.local/apps/api/internal/servers"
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
	publications, err := content.OpenReader(ctx, os.Getenv("FOLIO_CONTENT_READ_MODE"), os.Getenv("CONTENT_DATABASE_URL"), os.Getenv("CONTENT_ROLEPLAY_TOKEN"))
	if err != nil {
		return err
	}
	if publications != nil {
		defer publications.Close()
	}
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
	server := &http.Server{Addr: net.JoinHostPort(cfg.Host, cfg.Port), Handler: router.NewWithContent(db, logger, publications, runtime)}
	switch os.Getenv("FOLIO_CONTENT_WRITE_MODE") {
	case "":
		return servers.Serve(cleanup, server)
	case "embedded":
		ops, closeOps, err := content.OpenOperations(ctx, true)
		if err != nil {
			return err
		}
		defer closeOps()
		return servers.Serve(cleanup, server, ops)
	default:
		return errors.New("invalid FOLIO_CONTENT_WRITE_MODE")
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

// Select the deployment before opening a pool, registering routes or starting
// a worker. Headers, client locale and host names cannot select a database.
func runMarket(migrate bool) error {
	switch os.Getenv("FOLIO_MARKET") {
	case "", "cn":
		if os.Getenv("GLOBAL_DATABASE_URL") != "" || os.Getenv("GLOBAL_CONTENT_DATABASE_URL") != "" {
			return errors.New("global database settings require FOLIO_MARKET=global")
		}
		if migrate {
			return migrateOnly()
		}
		return run()
	case "global":
		return global.Run(migrate)
	default:
		return errors.New("invalid FOLIO_MARKET: expected cn or global")
	}
}

func main() {
	migrate := flag.Bool("migrate-only", false, "apply reader schema migrations and exit")
	flag.Parse()
	if err := runMarket(*migrate); err != nil {
		log.Fatal(err)
	}
}
