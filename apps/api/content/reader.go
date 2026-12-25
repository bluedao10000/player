// Package content provides the business API with a read-only view of released
// content. The publication writer and the reader-account database are separate.
package content

import (
	"context"
	"errors"
	"os"
	"strings"

	published "folio.local/apps/api/content/internal/handler/content"
	"folio.local/apps/api/internal/config"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Route string

const (
	Worlds   Route = "worlds"
	Weekly   Route = "weekly"
	Latest   Route = "latest"
	Roleplay Route = "roleplay"
)

type Reader struct {
	*published.Reader
	httpRoutes map[Route]bool
}

// A cutover is explicit and fixed at startup. A failed read must never trigger
// another source, which could serve an earlier revision of withdrawn content.
func httpRoutes(raw, token string) (map[Route]bool, error) {
	routes := make(map[Route]bool)
	if raw == "" {
		return routes, nil
	}
	for value := range strings.SplitSeq(raw, ",") {
		route := Route(strings.TrimSpace(value))
		if routes[route] {
			return nil, errors.New("duplicate FOLIO_CONTENT_HTTP_ROUTES entry")
		}
		switch route {
		case Weekly, Latest:
			if config.WeeklyContentOrigin() == nil {
				return nil, errors.New("weekly or latest reads require a valid weekly content origin")
			}
		case Worlds:
			if config.ContentOrigin() == nil {
				return nil, errors.New("world reads require a valid CONTENT_API_URL")
			}
		case Roleplay:
			if config.RoleplayContentOrigin() == nil {
				return nil, errors.New("roleplay reads require a valid roleplay content origin")
			}
		default:
			return nil, errors.New("invalid FOLIO_CONTENT_HTTP_ROUTES entry")
		}
		if (route == Roleplay || route == Latest) && strings.TrimSpace(token) == "" {
			return nil, errors.New("roleplay or latest reads require CONTENT_ROLEPLAY_TOKEN")
		}
		routes[route] = true
	}
	return routes, nil
}

// OpenReader leaves the existing per-route configuration in effect unless the
// operator explicitly selects embedded reads. Never infer a DSN from DATABASE_URL.
func OpenReader(ctx context.Context, mode, dsn, token string) (*Reader, error) {
	routes := os.Getenv("FOLIO_CONTENT_HTTP_ROUTES")
	switch mode {
	case "":
		if routes != "" {
			return nil, errors.New("FOLIO_CONTENT_HTTP_ROUTES requires embedded read mode")
		}
		return nil, nil
	case "embedded":
	default:
		return nil, errors.New("invalid FOLIO_CONTENT_READ_MODE")
	}
	if strings.TrimSpace(dsn) == "" {
		return nil, errors.New("embedded content reads require CONTENT_DATABASE_URL")
	}
	remote, err := httpRoutes(routes, token)
	if err != nil {
		return nil, err
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, errors.New("invalid CONTENT_DATABASE_URL")
	}
	cfg.ConnConfig.RuntimeParams["default_transaction_read_only"] = "on"
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, errors.New("cannot open content reader")
	}
	reader := published.NewReader(db, strings.TrimSpace(token))
	if err := reader.Check(ctx); err != nil {
		db.Close()
		return nil, errors.New("cannot read published content from CONTENT_DATABASE_URL")
	}
	return &Reader{Reader: reader, httpRoutes: remote}, nil
}

type readerKey struct{}

// WithReader binds a single source across the request, including revision
// checks performed inside reader-account transactions.
func WithReader(ctx context.Context, reader *Reader) context.Context {
	return context.WithValue(ctx, readerKey{}, reader)
}

func ForRoute(ctx context.Context, route Route) *Reader {
	reader, _ := ctx.Value(readerKey{}).(*Reader)
	if reader != nil && reader.httpRoutes[route] {
		return nil
	}
	return reader
}
