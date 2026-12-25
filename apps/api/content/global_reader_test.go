package content_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"folio.local/apps/agent/compat/global/roleplay"
	"folio.local/apps/api/content"
	"folio.local/apps/api/content/internal/testsupport"
	fixture "folio.local/apps/api/content/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

func TestGlobalContentDatesAndWithdrawal(t *testing.T) {
	t.Setenv("FOLIO_CONTENT_HTTP_ROUTES", "")
	ctx := t.Context()
	t.Setenv("CONTENT_DATABASE_URL", "invalid-secret")
	if r, err := content.OpenGlobalReader(ctx, "embedded", "", ""); r != nil || err == nil || !strings.Contains(err.Error(), "GLOBAL_CONTENT_DATABASE_URL") {
		t.Fatalf("global reader accepted domestic settings: %v", err)
	}
	db := testsupport.Database(t)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(fixture.SeedEmbeddedContent)
	const token = "global-token"
	reader, err := content.OpenGlobalReader(ctx, "embedded", os.Getenv("DATABASE_URL"), token)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	wrong := httptest.NewRecorder()
	reader.Weekly(wrong, httptest.NewRequest(http.MethodGet, "/api/v1/knowledge/weekly-updates?region=cn", nil), nil)
	if wrong.Code != http.StatusBadRequest {
		t.Fatal("global reader accepted domestic weekly region")
	}
	if _, err := reader.Latest(ctx, nil, nil); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("domestic latest: %v", err)
	}
	if _, err := reader.Activity(ctx, token, nil); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("domestic activity: %v", err)
	}

	exec(fixture.SetEpisodeRegions, "other", map[string]time.Time{"cn": time.Now()})
	if _, err := reader.Roleplay(ctx, token, "other", "episode-1", false); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("CN-only episode: %v", err)
	}
	if found, err := reader.WorldExists(ctx, "other"); err != nil || found {
		t.Fatalf("CN-only follow %v %v", found, err)
	}
	if _, err := reader.Roleplay(ctx, "wrong", "sample", "episode-1", false); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("wrong token: %v", err)
	}
	for _, region := range []string{"jp", "global"} {
		t.Run(region, func(t *testing.T) {
			stamp := time.Now().UTC().Truncate(time.Second)
			exec(fixture.SetEpisodeRegions, "sample", map[string]time.Time{region: stamp})
			raw, err := reader.Roleplay(ctx, token, "sample", "episode-1", false)
			var pub roleplay.Publication
			if err != nil || json.Unmarshal(raw, &pub) != nil || !pub.Aired("global", time.Now()) || pub.Regions["global"].Before(stamp) {
				t.Fatalf("air time %v: %s", err, raw)
			}
			if found, err := reader.WorldExists(ctx, "sample"); err != nil || !found {
				t.Fatalf("global follow %v %v", found, err)
			}
			out := httptest.NewRecorder()
			reader.Weekly(out, httptest.NewRequest(http.MethodGet, "/api/v1/knowledge/weekly-updates?region=global", nil), nil)
			if out.Code != 200 || !strings.Contains(out.Body.String(), "sample") || strings.Contains(out.Body.String(), "other") || strings.Contains(out.Body.String(), "private-dialogue") {
				t.Fatalf("weekly projection: %s", out.Body)
			}
		})
	}
	future := time.Now().Add(time.Hour)
	for _, dates := range []map[string]time.Time{{"jp": future}, {"jp": time.Now().Add(-time.Hour), "global": future}} {
		exec(fixture.SetEpisodeRegions, "sample", dates)
		raw, err := reader.Roleplay(ctx, token, "sample", "episode-1", true)
		var progress struct {
			Publication   roleplay.Publication
			GuessesClosed *bool
		}
		if err != nil || json.Unmarshal(raw, &progress) != nil || progress.GuessesClosed == nil || progress.Publication.Regions["global"].IsZero() || progress.Publication.Aired("global", time.Now()) {
			t.Fatalf("scheduled episode %v: %s", err, raw)
		}
	}
	exec(fixture.WithdrawEmbeddedContent)
	if _, err := reader.Roleplay(ctx, token, "sample", "episode-1", false); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("withdrawn episode: %v", err)
	}
}
