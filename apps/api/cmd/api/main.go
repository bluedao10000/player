package main

import (
	"context"
	"log"
	"net"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"go.uber.org/zap"

	"anime-agent/api/internal/config"
	"anime-agent/api/internal/handler/reader"
	"anime-agent/api/internal/observability"
	"anime-agent/api/internal/repository/database"
	queries "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/router"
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
	cleanup, stop := context.WithCancel(context.Background())
	defer stop()
	go reader.ResumeExplorations(cleanup, db)
	go reader.ResumeStoryScenes(cleanup, db)
	if os.Getenv("FOLIO_ANALYTICS_ENV") != "" {
		go expireReaderEvents(cleanup, db, logger)
	}
	cfg := config.LoadAPI()
	return router.New(db, logger).Run(net.JoinHostPort(cfg.Host, cfg.Port))
}
func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
