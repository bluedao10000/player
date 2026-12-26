package knowledge

import (
	"context"
	"encoding/json"
	"errors"

	"folio.local/apps/agent/suggestions"
	"folio.local/apps/api/internal/config"
	queries "folio.local/apps/api/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// attachCharacterTopics projects optional public characterTopics onto a character
// profile response from the derived chat_suggestions table. It works identically for
// both subscribed snapshots (site_knowledge_heads) and legacy projections (editor_raw_person).
// Profile edits change content_digest and immediately invalidate stale cached entries.
func attachCharacterTopics(ctx context.Context, db *pgxpool.Pool, work, slug string, body []byte) []byte {
	if !config.ChatOpeningSuggestionsEnabled() || len(body) == 0 || db == nil {
		return body
	}
	in, ok := suggestions.CharacterInputFromJSON(body)
	if !ok {
		return body
	}
	var rawSuggestions, rawPinned []byte
	var disabled bool
	err := db.QueryRow(ctx, queries.LookupChatSuggestions,
		suggestions.DefaultMarket,
		suggestions.DefaultLocale,
		string(suggestions.TaskCharacterTopics),
		work,
		slug,
		in.Digest(),
		suggestions.PolicyVersion,
	).Scan(&rawSuggestions, &rawPinned, &disabled)
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			return body
		}
		return body
	}
	if disabled {
		return body
	}
	var generated, pinned []string
	_ = json.Unmarshal(rawSuggestions, &generated)
	_ = json.Unmarshal(rawPinned, &pinned)
	topics := suggestions.MergePublicSuggestions(pinned, generated, suggestions.MaxCharacterTopics)
	if len(topics) == 0 {
		return body
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(body, &obj); err != nil {
		return body
	}
	encoded, err := json.Marshal(topics)
	if err != nil {
		return body
	}
	obj["characterTopics"] = encoded
	out, err := json.Marshal(obj)
	if err != nil {
		return body
	}
	return out
}
