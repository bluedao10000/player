package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"

	sqltest "folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

func clearMarket(t *testing.T) {
	t.Helper()
	for _, name := range []string{"FOLIO_MARKET", "GLOBAL_DATABASE_URL", "DATABASE_URL", "GLOBAL_CONTENT_DATABASE_URL", "CONTENT_DATABASE_URL", "FOLIO_CONTENT_WRITE_MODE", "FOLIO_CONTENT_READ_MODE", "FOLIO_CONTENT_HTTP_ROUTES", "KNOWLEDGE_VERIFY_SCHEMA_ONLY", "FOLIO_AGENT_READER_LANE"} {
		t.Setenv(name, "")
	}
}

func TestMarketConfiguration(t *testing.T) {
	for _, tc := range []struct {
		name, market, key, value, want string
	}{
		{"default", "", "", "", "DATABASE_URL"},
		{"explicit cn", "cn", "", "", "DATABASE_URL"},
		{"invalid", "international", "", "", "invalid FOLIO_MARKET"},
		{"global needs DSN", "global", "", "", "GLOBAL_DATABASE_URL"},
		{"blank DSN", "global", "GLOBAL_DATABASE_URL", "  ", "GLOBAL_DATABASE_URL"},
		{"domestic DSN only", "global", "DATABASE_URL", "private-secret", "rejects domestic"},
		{"domestic content", "global", "CONTENT_DATABASE_URL", "private-secret", "rejects domestic"},
		{"domestic writer", "global", "FOLIO_CONTENT_WRITE_MODE", "embedded", "rejects domestic"},
		{"unexpected global reader", "cn", "GLOBAL_DATABASE_URL", "private-secret", "require FOLIO_MARKET"},
		{"unexpected global content", "", "GLOBAL_CONTENT_DATABASE_URL", "private-secret", "require FOLIO_MARKET"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clearMarket(t)
			t.Setenv("FOLIO_MARKET", tc.market)
			if tc.key != "" {
				t.Setenv(tc.key, tc.value)
			}
			for _, migrate := range []bool{false, true} {
				err := runMarket(migrate)
				if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private-secret") {
					t.Fatalf("migrate=%v: %v", migrate, err)
				}
			}
		})
	}
}

func marketTestURL(t *testing.T) string {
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
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("market_%x", suffix)
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := admin.Exec(ctx, fmt.Sprintf(sqltest.CreateSchema, quoted)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(ctx, fmt.Sprintf(sqltest.DropSchema, quoted)); err != nil {
			t.Error(err)
		}
	})
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	return u.String()
}

func TestMarketMigrationsRejectForeignSchema(t *testing.T) {
	for market, other := range map[string]string{"cn": "global", "global": "cn"} {
		t.Run(market, func(t *testing.T) {
			clearMarket(t)
			dsn := marketTestURL(t)
			selectSource := func(m string) {
				t.Helper()
				t.Setenv("FOLIO_MARKET", m)
				t.Setenv("GLOBAL_DATABASE_URL", "")
				t.Setenv("DATABASE_URL", "")
				if m == "global" {
					t.Setenv("GLOBAL_DATABASE_URL", dsn)
				} else {
					t.Setenv("DATABASE_URL", dsn)
				}
			}
			selectSource(market)
			if err := runMarket(true); err != nil {
				t.Fatal(err)
			}
			// Both ledgers include 098.sql; neither can trust version numbers alone.
			selectSource(other)
			if err := runMarket(true); err == nil || !strings.Contains(err.Error(), "different Story project") {
				t.Fatalf("foreign migration result %v", err)
			}
			t.Setenv("KNOWLEDGE_VERIFY_SCHEMA_ONLY", "true")
			if err := runMarket(false); err == nil || !strings.Contains(err.Error(), "different Story project") {
				t.Fatalf("foreign read result %v", err)
			}
			t.Setenv("KNOWLEDGE_VERIFY_SCHEMA_ONLY", "")
			selectSource(market)
			if err := runMarket(true); err != nil {
				t.Fatalf("owner cannot reopen schema: %v", err)
			}
		})
	}
}
