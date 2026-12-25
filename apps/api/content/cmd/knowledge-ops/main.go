package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"syscall"

	"folio.local/apps/api/content"
	"folio.local/apps/api/internal/servers"
)

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	server, closeOps, err := content.OpenOperations(ctx, false)
	if err != nil {
		return err
	}
	defer closeOps()
	return servers.Serve(ctx, server)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
