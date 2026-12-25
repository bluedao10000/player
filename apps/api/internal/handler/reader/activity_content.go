package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content"
	"folio.local/apps/api/internal/config"
)

type activityMetadata struct {
	activityEpisode
	Episode   int                `json:"episode"`
	Revision  int64              `json:"revision"`
	Scenes    []activityScene    `json:"scenes"`
	Followups []activityFollowup `json:"followups"`
}

type activityScene struct {
	ID            string `json:"id"`
	CharacterName string `json:"characterName"`
}

type activityFollowup struct {
	Chapter         string `json:"chapter"`
	Episode         int    `json:"episode"`
	PredictionIndex int    `json:"predictionIndex"`
}

func (m activityMetadata) character(sceneID string) (string, bool) {
	for _, scene := range m.Scenes {
		if scene.ID == sceneID {
			return scene.CharacterName, true
		}
	}
	return "", false
}

func (m activityMetadata) reveal(row activityRow) activityFollowup {
	var latest activityFollowup
	if m.Revision != row.Revision {
		return latest
	}
	for _, ref := range m.Followups {
		if ref.PredictionIndex != row.PredictionIndex || ref.Episode <= m.Episode || !roleplay.ValidSlug(ref.Chapter) ||
			!config.RoleplayEpisodeEnabled(row.Work, ref.Chapter) {
			continue
		}
		if ref.Episode > latest.Episode || (ref.Episode == latest.Episode && ref.Chapter < latest.Chapter) {
			latest = ref
		}
	}
	return latest
}

func (s service) activityMetadata(ctx context.Context, rows []activityRow) (map[activityEpisode]activityMetadata, error) {
	items := make(map[activityEpisode]activityMetadata)
	remote := make(map[activityEpisode]bool)
	local := make(map[activityEpisode]bool)
	for _, row := range rows {
		if row.Kind == "exploration" || !validActivityRow(row) || !config.RoleplayEpisodeEnabled(row.Work, row.Chapter) {
			continue
		}
		scope := roleplayScope{work: row.Work, chapter: row.Chapter}
		if scope.usesPublishedContent(ctx) {
			remote[row.episode()] = true
		} else if row.Kind == "roleplay" {
			local[row.episode()] = true
		}
	}
	if err := loadPublishedActivityMetadata(ctx, remote, items); err != nil {
		return nil, err
	}
	for episode := range local {
		scope := roleplayScope{work: episode.Work, chapter: episode.Chapter}
		publication, err := scope.readerPublication(ctx, s.db)
		if errors.Is(err, roleplay.ErrPublicationUnavailable) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !publication.Aired("cn", time.Now()) {
			continue
		}
		item := activityMetadata{activityEpisode: episode, Episode: publication.Episode, Revision: publication.Revision}
		for _, scene := range publication.Scenes {
			item.Scenes = append(item.Scenes, activityScene{scene.ID, scene.CharacterName})
		}
		items[episode] = item
	}
	return items, nil
}

func loadPublishedActivityMetadata(ctx context.Context, requested map[activityEpisode]bool, items map[activityEpisode]activityMetadata) error {
	if len(requested) == 0 {
		return nil
	}
	token := strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN"))
	if token == "" || len(requested) > 60 {
		return errors.New("roleplay activity metadata endpoint unavailable")
	}
	input := struct {
		Region   string            `json:"region"`
		Episodes []activityEpisode `json:"episodes"`
	}{Region: "cn", Episodes: make([]activityEpisode, 0, len(requested))}
	for episode := range requested {
		input.Episodes = append(input.Episodes, episode)
	}
	if reader := content.ForRoute(ctx, content.Roleplay); reader != nil {
		keys, err := json.Marshal(input.Episodes)
		if err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		body, err := reader.Activity(ctx, token, keys)
		if err != nil {
			return err
		}
		return decodeActivityMetadata(bytes.NewReader(body), requested, items)
	}
	origin := config.RoleplayContentOrigin()
	if origin == nil && os.Getenv("ROLEPLAY_CONTENT_API_URL") == "" && os.Getenv("CONTENT_API_URL") == "" {
		origin = config.OpsChapterOrigin()
	}
	if origin == nil {
		return errors.New("roleplay activity metadata endpoint unavailable")
	}
	body, err := json.Marshal(input)
	if err != nil {
		return err
	}
	target := origin.JoinPath("api", "v1", "knowledge", "roleplay", "activity-metadata")
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Cache-Control", "no-store")
	response, err := roleplayContentHTTP.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return errors.New("roleplay activity metadata unavailable")
	}
	return decodeActivityMetadata(response.Body, requested, items)
}

func decodeActivityMetadata(body io.Reader, requested map[activityEpisode]bool, items map[activityEpisode]activityMetadata) error {
	var result struct {
		Items []activityMetadata `json:"items"`
	}
	decoder := json.NewDecoder(io.LimitReader(body, (512<<10)+1))
	if err := decoder.Decode(&result); err != nil {
		return err
	}
	if result.Items == nil || decoder.Decode(new(any)) != io.EOF || len(result.Items) > len(requested) {
		return errors.New("invalid roleplay activity metadata response")
	}
	for _, item := range result.Items {
		if !requested[item.activityEpisode] || item.Revision < 1 || item.Episode < 1 || items[item.activityEpisode].Revision != 0 {
			return errors.New("invalid roleplay activity metadata episode")
		}
		items[item.activityEpisode] = item
	}
	return nil
}
