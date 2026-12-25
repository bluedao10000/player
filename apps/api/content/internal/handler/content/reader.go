package content

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"time"

	"folio.local/apps/api/content/internal/repository/database"
	"folio.local/apps/api/content/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Reader exposes only the published projections. In particular its public
// handler never mounts the server-to-server roleplay or activity routes.
type Reader struct {
	db     *pgxpool.Pool
	token  string
	public http.Handler
}

func NewReader(db *pgxpool.Pool, token string) *Reader {
	return &Reader{db: db, token: token, public: Handler(db, "")}
}

func (r *Reader) Close() { r.db.Close() }

func (r *Reader) Check(ctx context.Context) error {
	_, err := r.db.Exec(ctx, catalog.CheckPublishedContent)
	return err
}

func (r *Reader) Public() http.Handler { return r.public }

func (r *Reader) Weekly(w http.ResponseWriter, req *http.Request, pilot []string) {
	weeklyUpdates(r.db, time.Now, pilot...).ServeHTTP(w, req)
}

func (r *Reader) Latest(ctx context.Context, works, episodes []string) ([]byte, error) {
	return readLatest(ctx, r.db, time.Now(), works, episodes)
}

func (r *Reader) WorldExists(ctx context.Context, work string) (bool, error) {
	_, err := database.ReadJSON(ctx, r.db, catalog.PublishedPage, work, "world")
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (r *Reader) authorized(token string) bool {
	return r.token != "" && subtle.ConstantTimeCompare([]byte(token), []byte(r.token)) == 1
}

func (r *Reader) Roleplay(ctx context.Context, token, work, chapter string, progress bool) ([]byte, error) {
	if !r.authorized(token) {
		return nil, pgx.ErrNoRows
	}
	return ReleasedRoleplay(ctx, r.db, work, chapter, progress)
}

// ReleasedRoleplay returns only the current CN projection. Callers must have
// authenticated either the reader service or the private editor before use.
func ReleasedRoleplay(ctx context.Context, db *pgxpool.Pool, work, chapter string, progress bool) ([]byte, error) {
	return database.ReadJSON(ctx, db, catalog.RegionalRoleplay, work, chapter, "cn", progress, heardBindings)
}

func (r *Reader) Activity(ctx context.Context, token string, keys []byte) ([]byte, error) {
	if !r.authorized(token) {
		return nil, pgx.ErrNoRows
	}
	return database.ReadJSON(ctx, r.db, catalog.RoleplayActivityMetadata, keys, "cn")
}
