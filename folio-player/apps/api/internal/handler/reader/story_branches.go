package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"

	"anime-agent/api/internal/service/readerquota"
	domain "anime-agent/api/internal/service/storysession"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func creativeEnabled() bool {
	return os.Getenv("FOLIO_STORY_RUNTIME_VARIANT") == "foundation-v1"
}

func (s service) branchRoutes(exploration *gin.RouterGroup) {
	g := exploration.Group("/branches", func(c *gin.Context) {
		if !uuid4.MatchString(c.Query("session")) {
			fail(c, 400, "请先打开一段作品对话。")
			return
		}
		if id := c.Param("branch"); id != "" && !uuid4.MatchString(id) {
			fail(c, 400, "没找到这条故事线。")
			return
		}
	})
	g.GET("", s.listBranches)
	g.POST("", s.createBranch)
	g.GET("/:branch", s.restoreBranch)
	g.GET("/:branch/compare", s.compareBranch)
	g.POST("/:branch/rollback", s.rollbackBranch)
	g.GET("/:branch/turns", s.branchTurns)
	g.POST("/:branch/turns", s.submitScene)
	g.GET("/:branch/memories", s.branchMemories)
	g.POST("/:branch/memories", s.editMemory)
	g.GET("/:branch/memories/:memory/history", s.retraceMemory)
}
func branchScope(c *gin.Context) domain.Scope {
	return domain.Scope{Reader: c.GetString("reader"), Work: c.Param("work"), Session: c.Query("session")}
}
func branchResponse(c *gin.Context, data any, err error) {
	var diagnostic *domain.Diagnostic
	switch {
	case errors.As(err, &diagnostic):
		c.AbortWithStatusJSON(422, gin.H{"error": "这一幕和前面剧情没接上，可以换个说法再试一次。", "diagnostic": diagnostic})
	case err == nil:
		// Readers receive story state and its sources. The model projection stays on the internal API.
		switch v := data.(type) {
		case domain.View:
			v.State.Understanding = nil
			data = v
		case domain.Result:
			v.State.Understanding = nil
			data = v
		case *domain.Result:
			public := *v
			public.State.Understanding = nil
			data = public
		}
		c.JSON(200, data)
	case errors.Is(err, readerquota.ErrExhausted):
		fail(c, 429, "今天的对话次数已用完，北京时间零点恢复。")
	case errors.Is(err, readerquota.ErrCreditsExhausted):
		fail(c, http.StatusPaymentRequired, "本期可用积分不足。正在生成的内容会暂占积分，可在「我的」查看余额。")
	case errors.Is(err, domain.ErrNotEnabled):
		fail(c, 403, "续写功能暂时不可用。")
	case errors.Is(err, pgx.ErrNoRows):
		fail(c, 404, "没找到这条故事线或对应的剧情记录。")
	case errors.Is(err, domain.ErrConflict):
		fail(c, 409, "这条故事线刚有更新，请刷新后再试。")
	case errors.Is(err, domain.ErrInvalid):
		fail(c, 422, "这一幕没能保存下来，请换个想法再试。")
	default:
		unavailable(c)
	}
}
func (s service) listBranches(c *gin.Context) {
	list, e := domain.List(c.Request.Context(), s.db, branchScope(c))
	branchResponse(c, gin.H{"branches": list}, e)
}
func (s service) restoreBranch(c *gin.Context) {
	v, e := domain.Get(c.Request.Context(), s.db, branchScope(c), c.Param("branch"))
	branchResponse(c, v, e)
}
func (s service) createBranch(c *gin.Context) {
	var in struct {
		ID     string  `json:"id"`
		Parent *string `json:"parentId"`
		At     *int64  `json:"parentRevision"`
	}
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) || in.Parent != nil && !uuid4.MatchString(*in.Parent) {
		fail(c, 400, "故事线参数有误，请重试。")
		return
	}
	v, e := domain.Create(c.Request.Context(), s.db, branchScope(c), in.ID, in.Parent, in.At)
	branchResponse(c, v, e)
}
func (s service) rollbackBranch(c *gin.Context) {
	var in struct {
		ID string `json:"id"`
		At *int64 `json:"revision"`
	}
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) || in.At == nil || *in.At < 0 {
		fail(c, 400, "请选择要回到的那一幕。")
		return
	}
	parent := c.Param("branch")
	v, e := domain.Create(c.Request.Context(), s.db, branchScope(c), in.ID, &parent, in.At)
	branchResponse(c, v, e)
}
func (s service) compareBranch(c *gin.Context) {
	other := c.Query("other")
	if !uuid4.MatchString(other) {
		fail(c, 400, "请先挑另一条要对比的故事线。")
		return
	}
	v, e := domain.Compare(c.Request.Context(), s.db, branchScope(c), c.Param("branch"), other)
	branchResponse(c, v, e)
}
func (s service) branchTurns(c *gin.Context) {
	turns, e := domain.History(c.Request.Context(), s.db, branchScope(c), c.Param("branch"))
	branchResponse(c, gin.H{"turns": turns}, e)
}
func (s service) branchMemories(c *gin.Context) {
	scope, subject, query := c.Query("scope"), c.Query("subject"), strings.ToLower(c.Query("q"))
	switch scope {
	case "work":
		source := c.Query("sourceTurnId")
		if !uuid4.MatchString(source) {
			fail(c, 400, "请先选定一段已聊过的剧情。")
			return
		}
		cards, e := domain.WorkMemory(c.Request.Context(), s.db, branchScope(c), c.Param("branch"), source, query)
		branchResponse(c, gin.H{"cards": cards}, e)
		return
	case "raw":
		exploration, story, e := domain.RawLog(c.Request.Context(), s.db, branchScope(c), c.Param("branch"))
		branchResponse(c, gin.H{"exploration": exploration, "turns": story}, e)
		return
	case "", "character", "session", "user":
	default:
		fail(c, 400, "不支持查看这一类记录。")
		return
	}
	v, e := domain.Get(c.Request.Context(), s.db, branchScope(c), c.Param("branch"))
	if e != nil {
		branchResponse(c, nil, e)
		return
	}
	memories := []domain.Memory{}
	for _, m := range v.State.Memories {
		if (scope == "" || scope == m.Scope) && (subject == "" || subject == m.Subject) && (query == "" || strings.Contains(strings.ToLower(m.Text+" "+m.Quote), query)) {
			memories = append(memories, m)
		}
	}
	sort.Slice(memories, func(i, j int) bool { return memories[i].ID < memories[j].ID })
	c.JSON(200, gin.H{"memories": memories})
}
func (s service) submitScene(c *gin.Context) {
	var in domain.Request
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) || !uuid4.MatchString(in.SourceTurnID) {
		fail(c, 400, "请先选好接在哪段剧情后面，再写下一幕的想法。")
		return
	}
	if len(os.Getenv("FOLIO_EXPLORATION_TOKEN")) < 32 {
		unavailable(c)
		return
	}
	out, e := domain.Enqueue(c.Request.Context(), s.db, branchScope(c), c.Param("branch"), in, creativeEnabled())
	if out != nil || e != nil {
		branchResponse(c, out, e)
		return
	}
	c.Header("Retry-After", "2")
	c.JSON(202, gin.H{"id": in.ID, "pending": true})
}

var storySceneClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func generateScene(ctx context.Context, in domain.SceneInput) (domain.Scene, error) {
	var out domain.Scene
	raw, err := json.Marshal(in)
	if err != nil {
		return out, err
	}
	base := strings.TrimRight(os.Getenv("KNOWLEDGE_RESEARCH_URL"), "/")
	if base == "" {
		base = "http://127.0.0.1:4312"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/internal/story/scene", bytes.NewReader(raw))
	if err != nil {
		return out, err
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv("FOLIO_EXPLORATION_TOKEN"))
	req.Header.Set("Content-Type", "application/json")
	resp, err := storySceneClient.Do(req)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case 200:
	case 202:
		return out, domain.ErrPending
	case 422:
		var rejected domain.Diagnostic
		if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&rejected) == nil {
			return out, domain.NewDiagnostic(rejected.Stage, rejected.Issues)
		}
		return out, domain.ErrInvalid
	case 400, 409:
		return out, domain.ErrInvalid
	default:
		return out, domain.ErrUnavailable
	}
	const max = 512 << 10
	raw, err = io.ReadAll(io.LimitReader(resp.Body, max+1))
	if err != nil {
		return out, err
	}
	if len(raw) > max {
		return out, domain.ErrInvalid
	}
	var envelope struct {
		Understanding                   *domain.Understanding
		Scene                           string
		FactReviewed, NarrativeReviewed bool
		Finalization                    json.RawMessage
	}
	if json.Unmarshal(raw, &envelope) != nil {
		return out, domain.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(envelope.Finalization))
	d.DisallowUnknownFields()
	if err = d.Decode(&out.Finalization); err != nil {
		return out, domain.ErrInvalid
	}
	out.Understanding = envelope.Understanding
	out.Scene = envelope.Scene
	out.FactReviewed = envelope.FactReviewed
	out.NarrativeReviewed = envelope.NarrativeReviewed
	return out, nil
}

func ResumeStoryScenes(ctx context.Context, db *pgxpool.Pool) {
	if len(os.Getenv("FOLIO_EXPLORATION_TOKEN")) < 32 {
		return
	}
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		did, err := domain.RunOne(ctx, db, generateScene)
		if err != nil && ctx.Err() == nil {
			log.Printf("story scene recovery: %v", err)
		}
		if did && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s service) editMemory(c *gin.Context) {
	var in domain.MemoryRequest
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) || !uuid4.MatchString(in.SourceTurnID) ||
		in.AnchorBranchID != "" && !uuid4.MatchString(in.AnchorBranchID) || in.AnchorSceneID != "" && !uuid4.MatchString(in.AnchorSceneID) {
		fail(c, 400, "请填写完整的故事约定。")
		return
	}
	out, e := domain.EditMemory(c.Request.Context(), s.db, branchScope(c), c.Param("branch"), in)
	branchResponse(c, out, e)
}

func (s service) retraceMemory(c *gin.Context) {
	history, e := domain.History(c.Request.Context(), s.db, branchScope(c), c.Param("branch"))
	if e != nil {
		branchResponse(c, nil, e)
		return
	}
	var selected []domain.Turn
	for _, turn := range history {
		for _, m := range turn.Finalization.Memories {
			if m.ID == c.Param("memory") {
				selected = append(selected, turn)
				break
			}
		}
	}
	if len(selected) == 0 {
		branchResponse(c, nil, pgx.ErrNoRows)
		return
	}
	c.JSON(200, gin.H{"turns": selected})
}
