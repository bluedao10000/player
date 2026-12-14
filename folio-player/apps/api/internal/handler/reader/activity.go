package reader

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	q "anime-agent/api/internal/repository/queries/reader"
	"folio.local/agent/roleplay"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

const (
	activityPageSize     = 30
	activityScanSize     = 48
	activityPreviewScan  = 6
	activityChatPreview  = 2
	activityGuessPreview = 3
)

type activityEpisode struct {
	Work    string `json:"work"`
	Chapter string `json:"chapter"`
}

type activityRow struct {
	Kind, Work, Chapter, Scene, SessionID string
	Revision                              int64
	PredictionIndex                       int
	UpdatedAt                             time.Time
	Key                                   string
	Episode                               int
	Timeline                              bool
}

func (r activityRow) episode() activityEpisode { return activityEpisode{r.Work, r.Chapter} }

type activityConversation struct {
	Kind          string `json:"kind"`
	Work          string `json:"work"`
	SessionID     string `json:"sessionId"`
	UpdatedAt     int64  `json:"updatedAt"`
	Chapter       string `json:"chapter,omitempty"`
	Scene         string `json:"scene,omitempty"`
	Revision      int64  `json:"revision,omitempty"`
	Episode       int    `json:"episode,omitempty"`
	CharacterName string `json:"characterName,omitempty"`
}

type activityGuess struct {
	Work            string `json:"work"`
	Chapter         string `json:"chapter"`
	Revision        int64  `json:"revision"`
	PredictionIndex int    `json:"predictionIndex"`
	UpdatedAt       int64  `json:"updatedAt"`
	Episode         int    `json:"episode,omitempty"`
	RevealChapter   string `json:"revealChapter,omitempty"`
	RevealEpisode   int    `json:"revealEpisode,omitempty"`
	Watched         *bool  `json:"watched,omitempty"`
}

type activityResponse struct {
	Conversations []activityConversation `json:"conversations"`
	Guesses       []activityGuess        `json:"guesses"`
	NextCursor    string                 `json:"nextCursor,omitempty"`
}

type activityCursor struct {
	Micros int64  `json:"t"`
	Key    string `json:"k"`
}

func decodeActivityCursor(raw []string) (*time.Time, string, error) {
	if len(raw) == 0 {
		return nil, "", nil
	}
	invalid := errors.New("invalid activity cursor")
	if len(raw) != 1 || len(raw[0]) > 560 {
		return nil, "", invalid
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(raw[0])
	var cursor activityCursor
	if err != nil || json.Unmarshal(decoded, &cursor) != nil || cursor.Micros < 1 || cursor.Micros > 253402300799999999 ||
		len(cursor.Key) < 1 || len(cursor.Key) > 370 {
		return nil, "", invalid
	}
	for _, char := range cursor.Key {
		if !(char >= 'a' && char <= 'z' || char >= '0' && char <= '9' || char == '-' || char == '_' || char == '/') {
			return nil, "", invalid
		}
	}
	updatedAt := time.UnixMicro(cursor.Micros)
	return &updatedAt, cursor.Key, nil
}

func (s service) authenticateActivity(c *gin.Context) {
	if c.GetHeader("Authorization") != "" {
		s.authenticate(c)
		return
	}
	s.authenticateChat(c)
}

func (s service) activity(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	updatedAt, key, err := decodeActivityCursor(c.Request.URL.Query()["cursor"])
	if err != nil {
		fail(c, http.StatusBadRequest, "活动分页链接无效，请重新加载。")
		return
	}
	ctx, reader := c.Request.Context(), c.GetString("reader")
	rows, err := s.db.Query(ctx, q.ReaderActivity, reader, c.GetBool("guest"), updatedAt, key, activityScanSize+1, activityPreviewScan)
	if err != nil {
		unavailable(c)
		return
	}
	activity, err := pgx.CollectRows(rows, pgx.RowToStructByPos[activityRow])
	if err != nil {
		unavailable(c)
		return
	}
	page, err := s.activityPage(ctx, activity, reader, characterScope(c).region)
	if err != nil {
		unavailable(c)
		return
	}
	c.JSON(http.StatusOK, page)
}

func (s service) activityPage(ctx context.Context, rows []activityRow, reader, region string) (activityResponse, error) {
	response := activityResponse{Conversations: []activityConversation{}, Guesses: []activityGuess{}}
	timeline, preview := rows, []activityRow(nil)
	if split := slices.IndexFunc(rows, func(row activityRow) bool { return !row.Timeline }); split >= 0 {
		timeline, preview = rows[:split], rows[split:]
	}
	window := timeline[:min(len(timeline), activityScanSize)]
	metadata, err := s.activityMetadata(ctx, slices.Concat(window, preview), region)
	if err != nil {
		return response, err
	}
	selected := make([]activityEpisode, 0, activityPageSize)
	seen := make(map[string]bool, activityPageSize)
	appendRow := func(row activityRow) {
		if seen[row.Key] || !validActivityRow(row) {
			return
		}
		item := metadata[row.episode()]
		if row.Kind == "guess" {
			if item.Revision != row.Revision {
				return
			}
			guess := activityGuess{Work: row.Work, Chapter: row.Chapter, Revision: row.Revision,
				PredictionIndex: row.PredictionIndex, UpdatedAt: row.UpdatedAt.UnixMilli(), Episode: item.Episode}
			if reveal := item.reveal(row); reveal.Chapter != "" {
				guess.RevealChapter, guess.RevealEpisode = reveal.Chapter, reveal.Episode
				selected = append(selected, activityEpisode{row.Work, reveal.Chapter})
			}
			response.Guesses = append(response.Guesses, guess)
			seen[row.Key] = true
			return
		}
		conversation := activityConversation{Kind: row.Kind, Work: row.Work, SessionID: row.SessionID,
			UpdatedAt: row.UpdatedAt.UnixMilli(), Chapter: row.Chapter, Scene: row.Scene, Revision: row.Revision, Episode: row.Episode}
		if row.Kind == "roleplay" {
			name, exists := item.character(row.Scene)
			if !exists || row.Revision != item.Revision {
				return
			}
			conversation.Episode, conversation.CharacterName = item.Episode, name
		}
		response.Conversations = append(response.Conversations, conversation)
		seen[row.Key] = true
	}
	consumed := 0
	for _, row := range window {
		if len(response.Conversations)+len(response.Guesses) == activityPageSize {
			break
		}
		consumed++
		appendRow(row)
	}
	for _, row := range preview {
		if (row.Kind == "guess" && len(response.Guesses) < activityGuessPreview) ||
			(row.Kind != "guess" && len(response.Conversations) < activityChatPreview) {
			appendRow(row)
		}
	}
	if err := s.setActivityRevealWatches(ctx, reader, selected, response.Guesses); err != nil {
		return response, err
	}
	if consumed < len(timeline) {
		last := timeline[consumed-1]
		value, err := json.Marshal(activityCursor{Micros: last.UpdatedAt.UnixMicro(), Key: last.Key})
		if err != nil {
			return response, err
		}
		response.NextCursor = base64.RawURLEncoding.EncodeToString(value)
	}
	return response, nil
}

func validActivityRow(row activityRow) bool {
	if !roleplay.ValidSlug(row.Work) || (row.Chapter != "" && !roleplay.ValidSlug(row.Chapter)) ||
		(row.Scene != "" && !roleplay.ValidSlug(row.Scene)) {
		return false
	}
	switch row.Kind {
	case "exploration":
		return uuid4.MatchString(row.SessionID)
	case "roleplay":
		return row.Chapter != "" && row.Scene != "" && row.Revision > 0 && uuid4.MatchString(row.SessionID)
	case "guess":
		return row.Chapter != "" && row.Revision > 0 && row.PredictionIndex >= 0
	default:
		return false
	}
}

func (s service) setActivityRevealWatches(ctx context.Context, reader string, selected []activityEpisode, guesses []activityGuess) error {
	if len(selected) == 0 {
		return nil
	}
	keys := make([]string, 0, len(selected))
	for _, key := range selected {
		keys = append(keys, key.Work+"/"+key.Chapter)
	}
	rows, err := s.db.Query(ctx, q.ActivityRevealWatches, reader, keys)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[activityEpisode])
	if err != nil {
		return err
	}
	watches := make(map[activityEpisode]bool, len(list))
	for _, key := range list {
		watches[key] = true
	}
	for i := range guesses {
		if guess := &guesses[i]; guess.RevealChapter != "" {
			watched := watches[activityEpisode{guess.Work, guess.RevealChapter}]
			guess.Watched = &watched
		}
	}
	return nil
}
