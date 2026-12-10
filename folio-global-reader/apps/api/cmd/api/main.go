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

func run(legacySandbox bool) error {
	if legacySandbox && (os.Getenv("WEB3_PAYMENT_ENABLED") == "true" || os.Getenv("PAYPAL_ENABLED") == "true") {
		return errors.New("legacy test payments require an isolated deployment without active checkout")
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
	var testPayments *payment.Sandbox
	if legacySandbox {
		testPayments, err = payment.NewSandbox(db)
		if err != nil {
			return err
		}
		if testPayments == nil {
			return errors.New("legacy payment sandbox is not enabled")
		}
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
		if !legacySandbox {
			payment.New(db).Run(cleanup, func(err error) {
				logger.Warn("USDC payment verification", zap.Error(err))
			})
		}
	}()
	defer func() {
		stop()
		<-verifierDone
		<-runtimeDone
	}()
	go reader.ResumeStoryScenes(cleanup, db, agents)
	if os.Getenv("FOLIO_ANALYTICS_ENV") != "" {
		go expireReaderEvents(cleanup, db, logger)
	}
	cfg := config.LoadAPI()
	engine := router.NewWithAgents(db, logger, agents, runtime)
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
	legacySandbox := flag.Bool("legacy-payment-sandbox", false, "run the isolated legacy Sepolia checkout")
	flag.Parse()
	if err := run(*legacySandbox); err != nil {
		log.Fatal(err)
	}
}
