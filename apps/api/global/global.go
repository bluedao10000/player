// Package global runs the international reader in the shared API binary.
package global

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"go.uber.org/zap"

	"folio.local/apps/api/content"
	"folio.local/apps/api/global/internal/config"
	"folio.local/apps/api/global/internal/handler/reader"
	"folio.local/apps/api/global/internal/observability"
	"folio.local/apps/api/global/internal/repository/database"
	queries "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/router"
	"folio.local/apps/api/global/internal/service/modelusage"
	"folio.local/apps/api/global/internal/service/payment"
	"folio.local/apps/api/internal/servers"
	"folio.local/apps/api/internal/service/aiprovider"
)

// Keep the retention task in the API process that owns the reader database.
func expireReaderEvents(ctx context.Context, db *pgxpool.Pool, logger *zap.Logger) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		run, cancel := context.WithTimeout(ctx, 30*time.Second)
		_, err := db.Exec(run, queries.ExpireEvents)
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Warn("reader event retention", zap.Error(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Run starts the global deployment, or applies its own migrations and exits.
// The global stack never opens the domestic reader or writer credentials.
func Run(migrateOnly bool) error {
	if !reader.GlobalMode() {
		return errors.New("global reader requires FOLIO_MARKET=global")
	}
	if os.Getenv("DATABASE_URL") != "" || os.Getenv("CONTENT_DATABASE_URL") != "" || os.Getenv("FOLIO_CONTENT_WRITE_MODE") != "" {
		return errors.New("global reader rejects domestic database and content writer settings")
	}
	if url, verifyOnly := config.Database(); strings.TrimSpace(url) == "" {
		return errors.New("FOLIO_MARKET=global requires GLOBAL_DATABASE_URL")
	} else if migrateOnly {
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
	agents, err := config.LoadAPIAgents()
	if err != nil {
		return err
	}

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
	publications, err := content.OpenGlobalReader(ctx, os.Getenv("FOLIO_CONTENT_READ_MODE"), os.Getenv("GLOBAL_CONTENT_DATABASE_URL"), os.Getenv("CONTENT_ROLEPLAY_TOKEN"))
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
	verifierDone := make(chan struct{})
	go func() {
		defer close(verifierDone)
		payment.New(db).Run(cleanup, func(err error) {
			logger.Warn("USDC payment verification", zap.Error(err))
		})
	}()
	defer func() {
		stop()
		<-verifierDone
		<-runtimeDone
	}()
	if os.Getenv("FOLIO_ANALYTICS_ENV") != "" {
		go expireReaderEvents(cleanup, db, logger)
	}
	cfg := config.LoadAPI()
	engine := router.NewWithContent(db, logger, agents, publications, runtime)
	server := &http.Server{Addr: net.JoinHostPort(cfg.Host, cfg.Port), Handler: engine}
	return servers.Serve(cleanup, server)
}
