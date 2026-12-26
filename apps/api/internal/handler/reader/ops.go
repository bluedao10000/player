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

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/internal/config"
	"folio.local/apps/api/internal/repository/catalog"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/modelusage"
	"github.com/gin-gonic/gin"
)

func (s service) opsRoutes(r *gin.Engine) {
	ops := r.Group("/api/internal/ops")
	ops.POST("/roleplay-preview", opsBearer("FOLIO_PREVIEW_TOKEN"), s.roleplayPreview)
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

func (s service) roleplayPreview(c *gin.Context) {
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
	scope := roleplayScope{work: in.Work, chapter: in.Chapter}
	scene, err := s.previewScene(ctx, scope, in.Scene)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	provider, err := aiprovider.CompanionConfig()
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	// Record platform usage only. Preview never opens a reader session or charges credits.
	if s.db != nil && strings.TrimSpace(os.Getenv("CONTENT_AI_MODE")) == "agent" {
		provider.Purpose, provider.Subject = "content", "ops/preview/"+modelusage.NewID()
		provider.Record = func(ctx context.Context, event modelusage.Event) error { return modelusage.Save(ctx, s.db, event) }
	}
	state, err := roleplay.Turn(ctx, streamRoleplay(provider), scene, roleplay.State{Mode: roleplay.Acting}, input, in.Locale)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	turn := gin.H{"answer": state.Turns[0].Answer}
	if state.Turns[0].Mood != "" {
		turn["mood"] = state.Turns[0].Mood
	}
	if state.Turns[0].Cue != "" {
		turn["cue"] = state.Turns[0].Cue
	}
	c.JSON(200, gin.H{"session": gin.H{"state": gin.H{"turns": []gin.H{turn}}}})
}

var uuid4 = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

type packRow struct {
	Pack     string    `json:"utmContent"`
	Clicks   int64     `json:"clicks"`
	First    int64     `json:"guestTurn1Users"`
	Second   int64     `json:"guestTurn2Users"`
	Third    int64     `json:"guestTurn3Users"`
	Logins   int64     `json:"claimedUsers"`
	Claimed  int64     `json:"registeredUsers"`
	SyncedAt time.Time `json:"syncedAt"`
}

func (s service) packMetrics(c *gin.Context) {
	if _, err := s.db.Exec(c.Request.Context(), q.ExpirePackVisits); err != nil {
		unavailable(c)
		return
	}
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
		if rows.Scan(&row.Pack, &row.Clicks, &row.First, &row.Second, &row.Claimed, &row.Third, &row.Logins) != nil {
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

// The domestic catalog can serve published scenes without a separate roleplay origin.
// Never substitute catalog data for a missing or withdrawn remote publication.
func (s service) previewScene(ctx context.Context, scope roleplayScope, id string) (roleplay.Scene, error) {
	if scope.usesPublishedContent(ctx) {
		pub, err := scope.publication(ctx)
		if err != nil {
			return roleplay.Scene{}, err
		}
		scene, ok := pub.Scene(id)
		if !ok {
			return roleplay.Scene{}, roleplay.ErrPublicationUnavailable
		}
		return scene, nil
	}
	if s.db == nil || !config.RoleplayEpisodeEnabled(scope.work, scope.chapter) {
		return roleplay.Scene{}, roleplay.ErrPublicationUnavailable
	}
	raw, err := catalog.Scene(ctx, s.db, scope.work, id)
	if err != nil {
		return roleplay.Scene{}, err
	}
	return publishedPreviewScene(raw, scope.chapter, id)
}

func publishedPreviewScene(raw []byte, chapter, id string) (roleplay.Scene, error) {
	var page struct {
		Scene struct {
			Slug, Title, Text string
			Chapter           string `json:"chapter_slug"`
		}
		Cast []struct{ Slug, Name, Role string } `json:"scene_cast"`
	}
	if json.Unmarshal(raw, &page) != nil || page.Scene.Slug != id || page.Scene.Chapter != chapter || strings.TrimSpace(page.Scene.Text) == "" || len(page.Cast) == 0 {
		return roleplay.Scene{}, roleplay.ErrPublicationUnavailable
	}
	// Match the default cast member selected by folio-ops for a public scene.
	member := page.Cast[0]
	if !roleplay.ValidSlug(member.Slug) || strings.TrimSpace(member.Name) == "" {
		return roleplay.Scene{}, roleplay.ErrPublicationUnavailable
	}
	return roleplay.Scene{ID: id, Character: member.Slug, CharacterName: member.Name, Label: page.Scene.Title,
		Disposition: member.Role, Situation: page.Scene.Text, Goal: "用角色自己的口吻接住对方的话，说出具体的想法或行动。"}, nil
}
