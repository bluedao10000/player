package content

import (
	"context"
	"encoding/json"
	"os"
	"strconv"
	"strings"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/agent/suggestions"
	"folio.local/apps/api/content/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5/pgxpool"
)

func chatOpeningSuggestionsEnabled() bool {
	raw := strings.TrimSpace(os.Getenv("CHAT_OPENING_SUGGESTIONS_ENABLED"))
	enabled, err := strconv.ParseBool(raw)
	return raw == "" || (err == nil && enabled)
}

func lookupPublicSuggestions(ctx context.Context, db *pgxpool.Pool, kind suggestions.TaskKind, work, targetKey, digest string) []string {
	if db == nil || !chatOpeningSuggestionsEnabled() {
		return nil
	}
	var rawSuggestions, rawPinned []byte
	var disabled bool
	err := db.QueryRow(ctx, catalog.LookupChatSuggestions,
		suggestions.DefaultMarket,
		suggestions.DefaultLocale,
		string(kind),
		work,
		targetKey,
		digest,
		suggestions.PolicyVersion,
	).Scan(&rawSuggestions, &rawPinned, &disabled)
	if err != nil || disabled {
		return nil
	}
	var generated, pinned []string
	_ = json.Unmarshal(rawSuggestions, &generated)
	_ = json.Unmarshal(rawPinned, &pinned)
	return suggestions.MergePublicSuggestions(pinned, generated, kind.MaxItems())
}

func attachCharacterTopics(ctx context.Context, db *pgxpool.Pool, work, slug string, body []byte) []byte {
	if !chatOpeningSuggestionsEnabled() || len(body) == 0 || db == nil {
		return body
	}
	in, ok := suggestions.CharacterInputFromJSON(body)
	if !ok {
		return body
	}
	topics := lookupPublicSuggestions(ctx, db, suggestions.TaskCharacterTopics, work, slug, in.Digest())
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

func attachRoleplaySceneOpeners(ctx context.Context, db *pgxpool.Pool, region string, progress bool, body []byte) []byte {
	if region != "cn" || !chatOpeningSuggestionsEnabled() || len(body) == 0 || db == nil {
		return body
	}
	if progress {
		var envelope map[string]json.RawMessage
		if err := json.Unmarshal(body, &envelope); err != nil {
			return body
		}
		rawPub, ok := envelope["publication"]
		if !ok {
			return body
		}
		updated := attachPublicationOpeners(ctx, db, rawPub)
		if updated == nil {
			return body
		}
		envelope["publication"] = updated
		out, err := json.Marshal(envelope)
		if err != nil {
			return body
		}
		return out
	}
	if updated := attachPublicationOpeners(ctx, db, body); updated != nil {
		return updated
	}
	return body
}

func attachPublicationOpeners(ctx context.Context, db *pgxpool.Pool, rawPub []byte) []byte {
	var pub roleplay.Publication
	if err := json.Unmarshal(rawPub, &pub); err != nil || len(pub.Scenes) == 0 {
		return nil
	}
	startersByScene := make(map[string][]string, len(pub.Scenes))
	for _, scene := range pub.Scenes {
		in := suggestions.SceneOpenerInputFromScene(pub, scene, suggestions.DefaultLocale)
		if starters := lookupPublicSuggestions(ctx, db, suggestions.TaskSceneOpeners, pub.Work, in.TargetKey(), in.Digest()); len(starters) > 0 {
			startersByScene[scene.ID] = starters
		}
	}
	if len(startersByScene) == 0 {
		return nil
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(rawPub, &doc); err != nil {
		return nil
	}
	var scenes []map[string]json.RawMessage
	if err := json.Unmarshal(doc["scenes"], &scenes); err != nil {
		return nil
	}
	changed := false
	for i := range scenes {
		var id string
		if err := json.Unmarshal(scenes[i]["id"], &id); err != nil {
			continue
		}
		starters, ok := startersByScene[id]
		if !ok || len(starters) == 0 {
			continue
		}
		encoded, err := json.Marshal(starters)
		if err != nil {
			continue
		}
		scenes[i]["readerStarters"] = encoded
		changed = true
	}
	if !changed {
		return nil
	}
	encodedScenes, err := json.Marshal(scenes)
	if err != nil {
		return nil
	}
	doc["scenes"] = encodedScenes
	out, err := json.Marshal(doc)
	if err != nil {
		return nil
	}
	return out
}
