package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"folio.local/apps/api/content/internal/service/knowledge"
	"github.com/jackc/pgx/v5"
)

func run() error {
	if len(os.Args) < 2 {
		return errors.New("expected export, withdraw, or import")
	}
	flags := flag.NewFlagSet(os.Args[1], flag.ContinueOnError)
	market := flags.String("market", "cn", "target subscription: cn")
	work := flags.String("work", "", "published work slug")
	dir := flags.String("dir", "", "trusted channel directory")
	watch := flags.Bool("watch", false, "continue checking for new releases")
	if err := flags.Parse(os.Args[2:]); err != nil {
		return err
	}
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		return errors.New("set DATABASE_URL")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := pgx.Connect(ctx, url)
	if err != nil {
		return err
	}
	defer db.Close(ctx)
	switch os.Args[1] {
	case "export", "withdraw":
		r, err := knowledge.PublishKnowledge(ctx, db, *market, *work, os.Args[1] == "withdraw")
		if err != nil {
			return err
		}
		if *dir != "" {
			return saveRelease(*dir, r)
		}
		b, err := json.Marshal(r)
		if err != nil {
			return err
		}
		if len(b)+1 > maxBytes {
			return errors.New("work exceeds 64 MiB")
		}
		_, err = os.Stdout.Write(append(b, 10))
		return err
	case "import":
		r, err := readRelease(os.Stdin)
		if err != nil {
			return err
		}
		return knowledge.InstallKnowledge(ctx, db, *market, r)
	case "subscribe":
		return subscribe(ctx, db, *market, *dir, *watch)
	default:
		return fmt.Errorf("unknown operation %q", os.Args[1])
	}
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
