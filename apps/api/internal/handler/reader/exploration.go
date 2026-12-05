package reader

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/readerquota"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type exploreInput struct {
	ID            string `json:"id"`
	Question      string `json:"question"`
	Chapter       string `json:"chapter"`
	Scene         string `json:"scene"`
	AllowSpoilers bool   `json:"allowSpoilers"`
}
type MediaPerson struct {
	Slug     string `json:"slug"`
	Name     string `json:"name"`
	Portrait string `json:"portrait"`
	Href     string `json:"href"`
}

type ExplorationMedia struct {
	ID             string        `json:"id"`
	Kind           string        `json:"kind"`
	AfterParagraph int           `json:"afterParagraph"`
	CardIDs        []string      `json:"cardIds"`
	Person         *MediaPerson  `json:"person,omitempty"`
	Line           string        `json:"line,omitempty"`
	People         []MediaPerson `json:"people,omitempty"`
	Origin         string        `json:"origin,omitempty"`
	Image          string        `json:"image,omitempty"`
	Chapter        string        `json:"chapter,omitempty"`
	Scene          string        `json:"scene,omitempty"`
	Block          string        `json:"block,omitempty"`
	Href           string        `json:"href,omitempty"`
	Caption        string        `json:"caption,omitempty"`
	Credit         string        `json:"credit,omitempty"`
}

type AnswerBinding struct {
	Paragraph int      `json:"paragraph"`
	CardIDs   []string `json:"cardIds"`
}

type CompanionPresentation struct {
	Media     []ExplorationMedia `json:"media"`
	Bindings  []AnswerBinding    `json:"bindings"`
	FollowUps []string           `json:"followUps"`
}

func (in exploreInput) requestHash() [sha256.Size]byte {
	// Hash the caller's intent before filling in any session defaults.
	normalized, _ := json.Marshal(struct {
		Question      string `json:"question"`
		Chapter       string `json:"chapter"`
		Scene         string `json:"scene"`
		AllowSpoilers bool   `json:"allowSpoilers"`
	}{strings.TrimSpace(in.Question), in.Chapter, in.Scene, in.AllowSpoilers})
	return sha256.Sum256(normalized)
}

type exploreTurn struct {
	ID            string              `json:"id"`
	Question      string              `json:"question"`
	Status        string              `json:"status"`
	Answer        string              `json:"answer"`
	AnswerStatus  *string             `json:"answerStatus,omitempty"`
	Cards         json.RawMessage     `json:"cards"`
	Chapter       string              `json:"chapter"`
	Scene         string              `json:"scene"`
	Revision      *int                `json:"revision,omitempty"`
	LastTool      *string             `json:"lastTool,omitempty"`
	Artifact      json.RawMessage     `json:"artifact,omitempty"`
	Research      json.RawMessage     `json:"research,omitempty"`
	Process       json.RawMessage     `json:"process,omitempty"`
	Outcome       *string             `json:"outcome,omitempty"`
	ErrorCode     *string             `json:"errorCode,omitempty"`
	UsedWeb       *bool               `json:"usedWeb,omitempty"`
	AllowSpoilers *bool               `json:"allowSpoilers,omitempty"`
	Seq           *string             `json:"seq,omitempty"`
	Media         *[]ExplorationMedia `json:"media,omitempty"`
	Bindings      *[]AnswerBinding    `json:"bindings,omitempty"`
	FollowUps     *[]string           `json:"followUps,omitempty"`
	StreamVersion *int                `json:"streamVersion,omitempty"`
	StreamAttempt *int                `json:"streamAttempt,omitempty"`
}

type exploreSession struct {
	ID      string `json:"sessionId"`
	Chapter string `json:"chapter"`
	Scene   string `json:"scene"`
}

type exploreSessionSummary struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Chapter string `json:"chapter"`
	Scene   string `json:"scene"`
}

func (s service) explorationRoutes(r *gin.Engine, g *gin.RouterGroup) {
	group := g.Group("/exploration/:work")
	s.branchRoutes(group)
	group.GET("", s.explorationState)
	group.GET("/turns/:id", s.explorationTurn)
	group.GET("/turns/:id/events", s.explorationEvents)
	group.POST("", s.submitTurn)
	group.POST("/position", s.saveExplorePosition)
	group.GET("/sessions", s.explorationSessions)
	group.POST("/sessions", s.createExplorationSession)
	group.POST("/interrupt", s.interruptTurn)
	r.POST("/internal/exploration/tools", s.explorationTool)
}

func scopeError(c *gin.Context, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 404, "没找到要聊的章节或场景。可以回作品页看看。")
		return
	}
	unavailable(c)
}

var errTurnConflict = errors.New("turn conflict")

func validExploreLocation(work string, in exploreInput) bool {
	return len(work) <= 160 && len(in.Chapter) <= 160 && len(in.Scene) <= 160
}

func (s service) requestExploreSession(c *gin.Context, in exploreInput) (exploreSession, bool) {
	requested := c.Query("session")
	if requested != "" && !uuid4.MatchString(requested) {
		fail(c, 400, "这个对话链接打不开。")
		return exploreSession{}, false
	}
	session, err := s.selectExploreSession(c.Request.Context(), c.GetString("reader"), c.Param("work"), requested, requested == "", in)
	if requested != "" && errors.Is(err, pgx.ErrNoRows) {
		c.AbortWithStatusJSON(404, gin.H{"code": "session_unavailable", "error": "这个账户打不开这段对话。"})
		return exploreSession{}, false
	}
	if err != nil {
		scopeError(c, err)
		return exploreSession{}, false
	}
	return session, true
}

func (s service) selectExploreSession(ctx context.Context, reader, work, requested string, create bool, in exploreInput) (exploreSession, error) {
	var session exploreSession
	err := s.db.QueryRow(ctx, q.Exploration["Session"], reader, work, requested).Scan(&session.ID, &session.Chapter, &session.Scene)
	if !errors.Is(err, pgx.ErrNoRows) || !create {
		return session, err
	}
	chapter, scene, err := s.initialExplorePosition(ctx, reader, work, in)
	if err != nil {
		return session, err
	}
	if requested == "" {
		err = s.db.QueryRow(ctx, q.Exploration["InitialSession"], reader, work, chapter, scene).Scan(&session.ID, &session.Chapter, &session.Scene)
	} else {
		err = s.db.QueryRow(ctx, q.Exploration["CreateSession"], reader, work, requested, chapter, scene).Scan(&session.ID, &session.Chapter, &session.Scene)
	}
	return session, err
}

func (s service) initialExplorePosition(ctx context.Context, reader, work string, in exploreInput) (string, string, error) {
	if in.Chapter != "" || in.Scene != "" {
		chapter, err := domain.ResolveScope(ctx, s.db, work, in.Chapter, in.Scene)
		return chapter, in.Scene, err
	}
	var chapter, scene string
	err := s.db.QueryRow(ctx, q.Exploration["SavedExplorePosition"], reader, work).Scan(&chapter, &scene)
	if err == nil {
		chapter, err = domain.ResolveScope(ctx, s.db, work, chapter, scene)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		chapter, err = domain.ResolveScope(ctx, s.db, work, "", "")
		scene = ""
	}
	return chapter, scene, err
}

func (s service) explorationSessions(c *gin.Context) {
	ctx := c.Request.Context()
	reader, work := c.GetString("reader"), c.Param("work")
	current, err := s.selectExploreSession(ctx, reader, work, "", true, exploreInput{})
	if err != nil {
		scopeError(c, err)
		return
	}
	rows, err := s.db.Query(ctx, q.Exploration["Sessions"], reader, work)
	if err != nil {
		unavailable(c)
		return
	}
	sessions, err := pgx.CollectRows(rows, pgx.RowToStructByPos[exploreSessionSummary])
	if err != nil {
		unavailable(c)
		return
	}
	if len(sessions) > 0 {
		current.ID = sessions[0].ID
	}
	c.JSON(200, gin.H{"work": work, "sessionId": current.ID, "sessions": sessions})
}

func (s service) createExplorationSession(c *gin.Context) {
	reader, work := c.GetString("reader"), c.Param("work")
	var in exploreInput
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) || !validExploreLocation(work, in) {
		fail(c, 400, "新对话没建好，请回作品页重试。")
		return
	}
	session, err := s.selectExploreSession(c.Request.Context(), reader, work, in.ID, true, in)
	if err != nil {
		scopeError(c, err)
		return
	}
	s.respondExploreState(c, session.ID)
}

func (s service) explorationState(c *gin.Context) {
	if session, ok := s.requestExploreSession(c, exploreInput{}); ok {
		s.respondExploreState(c, session.ID)
	}
}

func (s service) respondExploreState(c *gin.Context, sessionID string) {
	ctx := c.Request.Context()
	reader, work := c.GetString("reader"), c.Param("work")
	var session exploreSession
	err := s.db.QueryRow(ctx, q.Exploration["TouchSession"], reader, work, sessionID).Scan(&session.ID, &session.Chapter, &session.Scene)
	if err != nil {
		scopeError(c, err)
		return
	}
	if err = s.dispatchTurn(ctx, reader, work, session.ID); err != nil {
		unavailable(c)
		return
	}
	rows, err := s.db.Query(ctx, q.Exploration["Turns"], reader, work, session.ID, nil)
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
	response := gin.H{"work": work, "sessionId": session.ID, "chapter": session.Chapter, "scene": session.Scene, "turns": turns}
	if creativeEnabled() {
		response["storyBranchesEnabled"] = true
	}
	c.JSON(200, response)
}

func (s service) submitTurn(c *gin.Context)          { s.writeExploration(c, true) }
func (s service) saveExplorePosition(c *gin.Context) { s.writeExploration(c, false) }
func (s service) writeExploration(c *gin.Context, submit bool) {
	ctx := c.Request.Context()
	reader, work := c.GetString("reader"), c.Param("work")
	var in exploreInput
	if c.ShouldBindJSON(&in) != nil {
		fail(c, 400, "这次请求没有发好，请重试。")
		return
	}
	in.Question = strings.TrimSpace(in.Question)
	if submit && (!uuid4.MatchString(in.ID) || in.Question == "" || utf8.RuneCountInString(in.Question) > 1500) {
		fail(c, 400, "问题没发出去，请检查内容再试。")
		return
	}
	if !validExploreLocation(work, in) {
		fail(c, 400, "没找到你读到的那一段。")
		return
	}
	initial := in
	if submit && in.AllowSpoilers {
		initial = exploreInput{}
	}
	session, ok := s.requestExploreSession(c, initial)
	if !ok {
		return
	}
	hash := in.requestHash()
	engine := explorationEngine(reader)
	enqueued := false
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, q.Exploration["LockSession"], reader, work, session.ID).Scan(&session.ID, &session.Chapter, &session.Scene); err != nil {
			return err
		}
		if submit {
			var question, oldChapter, oldScene string
			var storedHash []byte
			var oldAllowSpoilers bool
			err := tx.QueryRow(ctx, q.Exploration["Replay"], reader, work, session.ID, in.ID).
				Scan(&question, &oldChapter, &oldScene, &storedHash, &oldAllowSpoilers)
			if !errors.Is(err, pgx.ErrNoRows) {
				if err != nil {
					return err
				}
				if storedHash != nil {
					if !bytes.Equal(hash[:], storedHash) {
						return errTurnConflict
					}
					return nil
				}
				if question != in.Question || oldAllowSpoilers != in.AllowSpoilers || (in.Chapter != "" && oldChapter != in.Chapter) ||
					((in.Chapter != "" || in.Scene != "") && oldScene != in.Scene) {
					return errTurnConflict
				}
				return nil
			}
		}

		chapter, scene := in.Chapter, in.Scene
		if submit && chapter == "" && scene == "" {
			chapter, scene = session.Chapter, session.Scene
		}
		version, chapter, err := domain.ResolveVersion(ctx, tx, work, chapter, scene)
		if err != nil {
			return err
		}
		if submit {
			var anchor string
			if scene == "" {
				err := tx.QueryRow(ctx, q.Exploration["ReadAnchor"], reader, work, chapter, version).Scan(&anchor)
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
			}
			var effectiveChapter, effectiveScene string
			var members json.RawMessage
			err := tx.QueryRow(ctx, q.Exploration["FrozenExploreScope"], version, chapter, scene, in.AllowSpoilers, work).
				Scan(&effectiveChapter, &effectiveScene, &members)
			if err != nil {
				return err
			}
			if err := readerquota.Reserve(ctx, tx, reader); err != nil {
				return err
			}
			var run string
			err = tx.QueryRow(ctx, q.Exploration["Submit"], reader, work, session.ID, in.ID, in.Question, chapter, scene, version,
				anchor, engine, "conservative", in.AllowSpoilers, hash[:], effectiveChapter, effectiveScene, members).Scan(&run)
			if errors.Is(err, pgx.ErrNoRows) {
				return errTurnConflict
			}
			if err != nil {
				return err
			}
			enqueued = engine == "go_v1"
			if in.AllowSpoilers {
				return nil
			}
		}
		_, err = tx.Exec(ctx, q.Exploration["Position"], reader, work, session.ID, chapter, scene)
		return err
	})
	if errors.Is(err, readerquota.ErrExhausted) {
		fail(c, 429, "今天的对话次数已用完，北京时间零点恢复。")
		return
	}
	if errors.Is(err, errTurnConflict) {
		fail(c, 409, "上一条问题还在回答，或这个问题已经发过了。")
		return
	}
	if err != nil {
		scopeError(c, err)
		return
	}
	if enqueued && s.runtime != nil {
		s.runtime.wake()
	}
	s.respondExploreState(c, session.ID)
}

func (s service) interruptTurn(c *gin.Context) {
	var in exploreInput
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.ID) {
		fail(c, http.StatusBadRequest, "没能停止回答，请重试。")
		return
	}
	session, ok := s.requestExploreSession(c, exploreInput{})
	if !ok {
		return
	}
	ctx := c.Request.Context()
	var run, engine string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, q.Exploration["Interrupt"], c.GetString("reader"), c.Param("work"), session.ID, in.ID).Scan(&run, &engine, nil)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil || engine != "go_v1" {
			return err
		}
		_, err = tx.Exec(ctx, q.Exploration["NotifyExplorationStop"], run)
		return err
	})
	if err != nil {
		unavailable(c)
		return
	}
	if run != "" {
		if engine == "legacy_pi" {
			go interruptAgent(run)
		} else if s.runtime != nil {
			s.runtime.cancelRun(run)
			s.runtime.stream.wake(run)
		}
	}
	s.respondExploreState(c, session.ID)
}
