package testsupport

import (
	"context"
	"crypto/rand"
	"embed"
	"fmt"
	"net/url"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"folio.local/apps/api/content/internal/repository/database"
	sqltest "folio.local/apps/api/content/internal/testsupport/fixtures"
)

//go:embed worlddata/*.json
var WorldFiles embed.FS

func Database(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("KNOWLEDGE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set KNOWLEDGE_TEST_DATABASE_URL for PostgreSQL integration")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(ctx) })
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatal(err)
	}
	ns := fmt.Sprintf("kb_test_%x", suffix)
	if _, err = admin.Exec(ctx, fmt.Sprintf(sqltest.CreateSchema, pgx.Identifier{ns}.Sanitize())); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Exec(ctx, fmt.Sprintf(sqltest.DropSchema, pgx.Identifier{ns}.Sanitize())) })
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", ns)
	u.RawQuery = q.Encode()
	t.Setenv("DATABASE_URL", u.String())
	t.Setenv("KNOWLEDGE_ARCHIVE_DIR", t.TempDir())
	db, err := database.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}
