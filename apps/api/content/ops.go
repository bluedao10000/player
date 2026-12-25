package content

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"os"
	"time"

	"folio.local/apps/api/content/internal/handler/admin"
	"github.com/jackc/pgx/v5/pgxpool"
)

// OpenOperations shares the original handler, credentials, timeouts and
// publication receipts with the standalone command. Never attach it to the
// public router, even if both listeners run in the same process.
func OpenOperations(ctx context.Context, embedded bool) (*http.Server, func(), error) {
	addr := os.Getenv("KNOWLEDGE_OPS_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:4325"
	}
	if embedded {
		ap, err := netip.ParseAddrPort(addr)
		ip := ap.Addr().Unmap()
		if err != nil || ap.Port() == 0 || ip.Zone() != "" || !(ip.IsLoopback() || ip.IsPrivate()) {
			return nil, nil, errors.New("embedded KNOWLEDGE_OPS_LISTEN requires a private or loopback IP and port")
		}
	}
	dsn := os.Getenv("CONTENT_PUBLISH_DATABASE_URL")
	if dsn == "" {
		return nil, nil, errors.New("set CONTENT_PUBLISH_DATABASE_URL")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, nil, errors.New("invalid CONTENT_PUBLISH_DATABASE_URL")
	}
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, nil, errors.New("could not configure the Knowledge Ops database")
	}
	handler, err := admin.Handler(db, os.Getenv("KNOWLEDGE_DISCOVERY_TOKEN"), os.Getenv("KNOWLEDGE_EDITOR_TOKEN"))
	if err != nil {
		db.Close()
		return nil, nil, err
	}
	if embedded && db.Ping(ctx) != nil {
		db.Close()
		return nil, nil, errors.New("cannot reach publication database")
	}
	return &http.Server{
		Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 20 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 30 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}, db.Close, nil
}
