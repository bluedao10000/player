package aiprovider

import (
	"context"
	"folio.local/apps/api/content/internal/service/modelusage"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"strings"
)

// PreviewClient records the private Agent's platform usage separately from
// all reader transactions. No reader ID, prompt or answer enters this ledger.
func PreviewClient(db *pgxpool.Pool) (Client, error) {
	provider, err := StreamConfig("EDITOR_ROLEPLAY_MODEL")
	if err == nil && strings.TrimSpace(os.Getenv("CONTENT_AI_MODE")) == "agent" {
		provider.Purpose, provider.Subject = "content", "ops/draft-preview/"+modelusage.NewID()
		provider.Record = func(ctx context.Context, event modelusage.Event) error { return modelusage.Save(ctx, db, event) }
	}
	return provider, err
}
