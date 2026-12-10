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

	"github.com/jackc/pgx/v5/pgxpool"
	"go.uber.org/zap"

	"anime-agent/api/internal/config"
	"anime-agent/api/internal/handler/reader"
	"anime-agent/api/internal/observability"
	"anime-agent/api/internal/repository/database"
	queries "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/router"
	"anime-agent/api/internal/service/aiprovider"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/service/modelusage"
	"anime-agent/api/internal/service/payment"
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

func watchTestPayments(ctx context.Context, sandbox *payment.Sandbox, logger *zap.Logger) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		if _, err := sandbox.CheckNext(ctx); err != nil && ctx.Err() == nil {
			logger.Warn("test payment receipt check failed", zap.Error(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func run(seedDemo bool) error {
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
	if seedDemo {
		return knowledge.Sweep(ctx, db, "tidepost-original", true, false)
	}
	testPayments, err := payment.NewSandbox(db)
	if err != nil {
		return err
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
	go reader.ResumeStoryScenes(cleanup, db)
	if os.Getenv("FOLIO_ANALYTICS_ENV") != "" {
		go expireReaderEvents(cleanup, db, logger)
	}
	cfg := config.LoadAPI()
	engine := router.New(db, logger, runtime)
	if testPayments != nil {
		reader.GlobalPaymentRoutes(engine, db, testPayments)
		watcherDone := make(chan struct{})
		go func() {
			defer close(watcherDone)
			watchTestPayments(cleanup, testPayments, logger)
		}()
		defer func() {
			stop()
			<-watcherDone
		}()
	}
	server := &http.Server{Addr: net.JoinHostPort(cfg.Host, cfg.Port), Handler: engine}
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
func main() {
	seedDemo := flag.Bool("seed-demo", false, "import the bundled Tidepost work and exit")
	flag.Parse()
	if err := run(*seedDemo); err != nil {
		log.Fatal(err)
	}
}
