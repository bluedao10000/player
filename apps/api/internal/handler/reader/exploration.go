package reader

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type exploreInput struct {
	ID       string `json:"id"`
	Question string `json:"question"`
	Chapter  string `json:"chapter"`
	Scene    string `json:"scene"`
}
type exploreTurn struct {
	ID       string          `json:"id"`
	Question string          `json:"question"`
	Status   string          `json:"status"`
	Answer   string          `json:"answer"`
	Cards    json.RawMessage `json:"cards"`
	Chapter  string          `json:"chapter"`
	Scene    string          `json:"scene"`
}

func (s service) explorationRoutes(r *gin.Engine, g *gin.RouterGroup) {
	group := g.Group("/exploration/:work")
	group.GET("", s.explorationState)
	group.POST("", s.submitTurn)
	group.POST("/position", s.saveExplorePosition)
	group.POST("/interrupt", s.interruptTurn)
	r.POST("/internal/exploration/tools", s.explorationTool)
}

func scopeError(c *gin.Context, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 404, "没有找到可探索的已发布章节或场景")
		return
	}
	unavailable(c)
}

func (s service) explorationState(c *gin.Context) {
	ctx := c.Request.Context()
	reader, work := c.GetString("reader"), c.Param("work")
	var chapter, scene string
	err := s.db.QueryRow(ctx, q.Exploration["Session"], reader, work).Scan(&chapter, &scene)
	if errors.Is(err, pgx.ErrNoRows) {
		chapter, err = domain.ResolveScope(ctx, s.db, work, "", "")
	}
	if err != nil {
		scopeError(c, err)
		return
	}
	if err = s.dispatchTurn(ctx, reader, work); err != nil {
		unavailable(c)
		return
	}
	rows, err := s.db.Query(ctx, q.Exploration["Turns"], reader, work)
	if err != nil {
		unavailable(c)
		return
	}
	turns, err := pgx.CollectRows(rows, pgx.RowToStructByPos[exploreTurn])
	if err != nil {
		unavailable(c)
		return
	}
	if turns == nil {
		turns = []exploreTurn{}
	}
	c.JSON(200, gin.H{"work": work, "chapter": chapter, "scene": scene, "turns": turns})
}

var errTurnConflict = errors.New("turn conflict")

func (s service) submitTurn(c *gin.Context)          { s.writeExploration(c, true) }
func (s service) saveExplorePosition(c *gin.Context) { s.writeExploration(c, false) }
func (s service) writeExploration(c *gin.Context, submit bool) {
	ctx := c.Request.Context()
	reader, work := c.GetString("reader"), c.Param("work")
	var in exploreInput
	if c.ShouldBindJSON(&in) != nil {
		fail(c, 400, "请求格式无效")
		return
	}
	in.Question = strings.TrimSpace(in.Question)
	if submit && (!uuid4.MatchString(in.ID) || in.Question == "" || utf8.RuneCountInString(in.Question) > 1500) {
		fail(c, 400, "请提交有效的问题和回合编号")
		return
	}
	if len(work) > 160 || len(in.Chapter) > 160 || len(in.Scene) > 160 {
		fail(c, 400, "阅读位置无效")
		return
	}
	version, chapter, err := domain.ResolveVersion(ctx, s.db, work, in.Chapter, in.Scene)
	if err != nil {
		scopeError(c, err)
		return
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.Exploration["LockSession"], reader, work, chapter, in.Scene); err != nil {
			return err
		}
		if submit {
			tag, err := tx.Exec(ctx, q.Exploration["Submit"], reader, work, in.ID, in.Question, chapter, in.Scene, version)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				var question, oldChapter, oldScene string
				err = tx.QueryRow(ctx, q.Exploration["Replay"], reader, work, in.ID).Scan(&question, &oldChapter, &oldScene)
				if errors.Is(err, pgx.ErrNoRows) || err == nil && (question != in.Question || oldChapter != chapter || oldScene != in.Scene) {
					return errTurnConflict
				}
				return err
			}
		}
		_, err := tx.Exec(ctx, q.Exploration["Position"], reader, work, chapter, in.Scene)
		return err
	})
	if errors.Is(err, errTurnConflict) {
		fail(c, 409, "有进行中的问题，或回合编号已被使用")
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	s.explorationState(c)
}

func (s service) interruptTurn(c *gin.Context) {
	var in exploreInput
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) {
		fail(c, http.StatusBadRequest, "回合编号无效")
		return
	}
	var run string
	err := s.db.QueryRow(c.Request.Context(), q.Exploration["Interrupt"], c.GetString("reader"), c.Param("work"), in.ID).Scan(&run)
	if err == nil {
		go interruptAgent(run)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		unavailable(c)
		return
	}
	s.explorationState(c)
}
