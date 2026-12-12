package reader

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/aiprovider"
	"folio.local/agent/roleplay"
	"github.com/gin-gonic/gin"
)

func (s service) opsRoutes(r *gin.Engine) {
	ops := r.Group("/api/internal/ops")
	ops.POST("/roleplay-preview", opsBearer("FOLIO_PREVIEW_TOKEN"), roleplayPreview)
	ops.GET("/pack-metrics", opsBearer("PLAYER_METRICS_TOKEN"), s.packMetrics)
}

func opsBearer(name string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		token := strings.TrimSpace(os.Getenv(name))
		if token == "" {
			c.AbortWithStatus(503)
			return
		}
		headers := c.Request.Header.Values("Authorization")
		if len(headers) != 1 || subtle.ConstantTimeCompare(tokenDigest(headers[0]), tokenDigest("Bearer "+token)) != 1 {
			c.AbortWithStatus(401)
		}
	}
}

func roleplayPreview(c *gin.Context) {
	var in struct {
		Work    string `json:"workSlug"`
		Chapter string `json:"chapterSlug"`
		Scene   string `json:"sceneId"`
		Locale  string `json:"locale"`
		Turns   []struct {
			Action roleplay.Action `json:"action"`
			Text   string          `json:"text"`
		} `json:"turns"`
	}
	d := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10))
	d.DisallowUnknownFields()
	if d.Decode(&in) != nil || d.Decode(&struct{}{}) != io.EOF || len(in.Turns) != 1 ||
		!roleplay.ValidSlug(in.Work) || !roleplay.ValidSlug(in.Chapter) || !roleplay.ValidSlug(in.Scene) ||
		(in.Locale != "zh-CN" && in.Locale != "en") {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	input := roleplay.Input{Action: in.Turns[0].Action, Text: in.Turns[0].Text}
	if input.Validate() != nil || input.Intent() != roleplay.Speak || utf8.RuneCountInString(input.Text) > 600 {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 35*time.Second)
	defer cancel()
	scope := roleplayScope{work: in.Work, chapter: in.Chapter, region: "cn"}
	publication, err := scope.publication(ctx)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	scene, ok := publication.Scene(in.Scene)
	if !ok {
		roleplayFailure(c, roleplay.ErrPublicationUnavailable)
		return
	}
	provider, err := aiprovider.CompanionConfig()
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	state, err := roleplay.Turn(ctx, streamRoleplay(provider), scene, roleplay.State{Mode: roleplay.Acting}, input, in.Locale)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	c.JSON(200, gin.H{"session": gin.H{"state": gin.H{"turns": []gin.H{{"answer": state.Turns[0].Answer}}}}})
}

var packUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type packRow struct {
	Pack     string    `json:"utmContent"`
	Clicks   int64     `json:"clicks"`
	First    int64     `json:"guestTurn1Users"`
	Second   int64     `json:"guestTurn2Users"`
	Claimed  int64     `json:"registeredUsers"`
	SyncedAt time.Time `json:"syncedAt"`
}

func (s service) packMetrics(c *gin.Context) {
	synced := time.Now().UTC()
	rows, err := s.db.Query(c.Request.Context(), q.PackMetrics)
	if err != nil {
		unavailable(c)
		return
	}
	defer rows.Close()
	result := []packRow{}
	for rows.Next() {
		row := packRow{SyncedAt: synced}
		if rows.Scan(&row.Pack, &row.Clicks, &row.First, &row.Second, &row.Claimed) != nil {
			unavailable(c)
			return
		}
		result = append(result, row)
	}
	if rows.Err() != nil {
		unavailable(c)
		return
	}
	c.JSON(200, gin.H{"rows": result})
}
