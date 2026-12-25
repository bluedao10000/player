package reader

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	packs "folio.local/apps/api/internal/repository/queries/companion"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/companion"
	domain "folio.local/apps/api/internal/service/exploration"
	"folio.local/apps/api/internal/service/readerquota"
	"folio.local/apps/api/internal/service/roleplayrun"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type exploreInput struct {
	RetryFailed bool            `json:"retryFailed,omitempty"`
	ID          string          `json:"id"`
	Question    string          `json:"question"`
	Chapter     string          `json:"chapter"`
	Scene       string          `json:"scene"`
	ContextKind string          `json:"contextKind,omitempty"`
	Locale      json.RawMessage `json:"locale,omitempty"`
}

// An empty result denotes an explicitly unsupported request value.
func explorationResponseLocale(raw json.RawMessage) string {
	if len(raw) == 0 {
		return domain.DefaultResponseLocale
	}
	var locale string
	if json.Unmarshal(raw, &locale) != nil {
		return ""
	}
	switch locale {
	case "zh", domain.DefaultResponseLocale:
		return domain.DefaultResponseLocale
	case "en", "ja", "ko":
		return locale
	default:
		return ""
	}
}

type MediaPerson = domain.MediaPerson
type ExplorationMedia = domain.ExplorationMedia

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
	return in.compatibleHash(false)
}

// Keep the persisted hash layout for idempotent retries from older clients.
// The obsolete bit never enters a model request or changes retrieval.
func (in exploreInput) compatibleHash(legacy bool) [sha256.Size]byte {
	normalized, _ := json.Marshal(struct {
		Question    string `json:"question"`
		Chapter     string `json:"chapter"`
		Scene       string `json:"scene"`
		Legacy      bool   `json:"allowSpoilers"`
		ContextKind string `json:"contextKind,omitempty"`
	}{strings.TrimSpace(in.Question), in.Chapter, in.Scene, legacy, in.ContextKind})
	return sha256.Sum256(normalized)
}

type exploreTurn struct {
	ID             string              `json:"id"`
	Question       string              `json:"question"`
	Status         string              `json:"status"`
	Answer         string              `json:"answer"`
	AnswerStatus   *string             `json:"answerStatus,omitempty"`
	Cards          json.RawMessage     `json:"cards"`
	Chapter        string              `json:"chapter"`
	Scene          string              `json:"scene"`
	Revision       *int                `json:"revision,omitempty"`
	LastTool       *string             `json:"lastTool,omitempty"`
	Artifact       json.RawMessage     `json:"artifact,omitempty"`
	Research       json.RawMessage     `json:"research,omitempty"`
	Process        json.RawMessage     `json:"process,omitempty"`
	Outcome        *string             `json:"outcome,omitempty"`
	ErrorCode      *string             `json:"errorCode,omitempty"`
	UsedWeb        *bool               `json:"usedWeb,omitempty"`
	Seq            *string             `json:"seq,omitempty"`
	Media          *[]ExplorationMedia `json:"media,omitempty"`
	Bindings       *[]AnswerBinding    `json:"bindings,omitempty"`
	FollowUps      *[]string           `json:"followUps,omitempty"`
	StreamVersion  *int                `json:"streamVersion,omitempty"`
	StreamAttempt  *int                `json:"streamAttempt,omitempty"`
	ContextKind    *string             `json:"contextKind,omitempty"`
	ResponseLocale string              `json:"response_locale"`
}

type exploreSession struct {
	guide       *opsGuide
	ID          string `json:"sessionId"`
	Chapter     string `json:"chapter"`
	Scene       string `json:"scene"`
	ContextKind string `json:"contextKind"`
}

type exploreSessionSummary struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Chapter string `json:"chapter"`
	Scene   string `json:"scene"`
}

func (s service) explorationRoutes(g *gin.RouterGroup) {
	group := g.Group("/exploration/:work")
	group.GET("", s.explorationState)
	group.GET("/turns/:id", s.explorationTurn)
	group.GET("/turns/:id/events", s.explorationEvents)
	group.POST("", s.submitTurn)
	group.POST("/position", s.saveExplorePosition)
	group.GET("/sessions", s.explorationSessions)
	group.POST("/sessions", s.createExplorationSession)
	group.POST("/interrupt", s.interruptTurn)
}

func scopeError(c *gin.Context, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		c.AbortWithStatusJSON(404, gin.H{"code": "scope_unavailable", "error": "这一段暂时聊不了，可以先回去读。"})
		return
	}
	unavailable(c)
}

var errTurnConflict = roleplayrun.ErrConflict

func validExploreLocation(work string, in exploreInput) bool {
	if len(work) > 160 || len(in.Chapter) > 160 || len(in.Scene) > 160 {
		return false
	}
	switch in.ContextKind {
	case "":
		return true
	case "work":
		return in.Scene == ""
	case "chapter":
		return in.Chapter != "" && in.Scene == ""
	case "scene":
		return in.Scene != ""
	default:
		return false
	}
}

func exploreKind(in exploreInput, fallback string) string {
	if in.ContextKind != "" {
		return in.ContextKind
	}
	if in.Scene != "" {
		return "scene"
	}
	if in.Chapter != "" {
		return "chapter"
	}
	return fallback
}

func (s service) requestExploreSession(c *gin.Context, in exploreInput) (exploreSession, bool) {
	requested := c.Query("session")
	if requested != "" && !uuid4.MatchString(requested) {
		fail(c, 400, "这个对话链接打不开。")
		return exploreSession{}, false
	}
	session, err := s.selectExploreSession(c.Request.Context(), c.GetString("reader"), c.Param("work"), requested, requested == "", in)
	if errors.Is(err, pgx.ErrNoRows) {
		if requested != "" {
			c.AbortWithStatusJSON(404, gin.H{"code": "session_unavailable", "error": "这个账户打不开这段对话。"})
			return exploreSession{}, false
		}
		if in.Chapter == "" && in.Scene == "" {
			c.AbortWithStatusJSON(404, gin.H{"code": "work_unavailable", "error": "这部作品的陪聊暂时还没准备好。"})
			return exploreSession{}, false
		}
	}
	if err != nil {
		scopeError(c, err)
		return exploreSession{}, false
	}
	return session, true
}

func (s service) selectExploreSession(ctx context.Context, reader, work, requested string, create bool, in exploreInput) (exploreSession, error) {
	var session exploreSession
	err := s.db.QueryRow(ctx, q.Exploration["Session"], reader, work, requested).Scan(&session.ID, &session.Chapter, &session.Scene, &session.ContextKind)
	if !errors.Is(err, pgx.ErrNoRows) || !create {
		return session, err
	}
	chapter, guide, err := s.explorePosition(ctx, work, in)
	session.guide = guide
	scene := in.Scene
	kind := exploreKind(in, "work")
	if err != nil {
		return session, err
	}
	if requested == "" {
		err = s.db.QueryRow(ctx, q.Exploration["InitialSession"], reader, work, chapter, scene, kind).Scan(&session.ID, &session.Chapter, &session.Scene, &session.ContextKind)
	} else {
		err = s.db.QueryRow(ctx, q.Exploration["CreateSession"], reader, work, requested, chapter, scene, kind).Scan(&session.ID, &session.Chapter, &session.Scene, &session.ContextKind)
	}
	return session, err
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
	err := s.db.QueryRow(ctx, q.Exploration["TouchSession"], reader, work, sessionID).Scan(&session.ID, &session.Chapter, &session.Scene, &session.ContextKind)
	if errors.Is(err, pgx.ErrNoRows) {
		c.AbortWithStatusJSON(404, gin.H{"code": "session_unavailable", "error": "这段对话暂时打不开。"})
		return
	}
	if err != nil {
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
	c.JSON(200, gin.H{"work": work, "sessionId": session.ID, "chapter": session.Chapter, "scene": session.Scene, "contextKind": session.ContextKind, "turns": turns})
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
	var responseLocale string
	if submit {
		responseLocale = explorationResponseLocale(in.Locale)
		if responseLocale == "" {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"code": "invalid_locale", "error": "Unsupported response language."})
			return
		}
	}
	in.Question = strings.TrimSpace(in.Question)
	if submit && (!uuid4.MatchString(in.ID) || in.Question == "" || utf8.RuneCountInString(in.Question) > 1500) {
		fail(c, 400, "问题没发出去，请检查内容再试。")
		return
	}
	if !validExploreLocation(work, in) || (in.RetryFailed && (!submit || c.Query("session") == "")) {
		fail(c, 400, "没找到你读到的那一段。")
		return
	}
	session, ok := s.requestExploreSession(c, in)
	if !ok {
		return
	}
	hash := in.requestHash()
	// Resolve remote material outside the session and quota locks. A replay
	// still returns the original turn even if the upstream is offline.
	guide := session.guide
	var guideErr error
	target := in
	if in.ContextKind == "" && in.Chapter == "" && in.Scene == "" {
		target.Chapter, target.Scene, target.ContextKind = session.Chapter, session.Scene, session.ContextKind
	}
	if guide == nil && !in.RetryFailed && strings.HasPrefix(target.Chapter, "episode-") && exploreKind(target, "work") == "chapter" {
		_, guide, guideErr = s.explorePosition(ctx, work, target)
	}

	enqueued := false
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if c.GetBool("guest") {
			if _, err := tx.Exec(ctx, q.LockReader, reader); err != nil {
				return err
			}
		}
		if err := tx.QueryRow(ctx, q.Exploration["LockSession"], reader, work, session.ID).Scan(&session.ID, &session.Chapter, &session.Scene, &session.ContextKind); err != nil {
			return err
		}
		if submit {
			var question, oldChapter, oldScene, oldLocale, oldStatus string
			var storedHash []byte

			err := tx.QueryRow(ctx, q.Exploration["Replay"], reader, work, session.ID, in.ID).
				Scan(&question, &oldChapter, &oldScene, &storedHash, &oldLocale, &oldStatus)
			if in.RetryFailed && errors.Is(err, pgx.ErrNoRows) {
				return errTurnConflict
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				if err != nil {
					return err
				}
				if responseLocale != oldLocale {
					return errTurnConflict
				}
				if storedHash != nil {
					if !bytes.Equal(hash[:], storedHash) {
						legacy := in.compatibleHash(true)
						if !bytes.Equal(legacy[:], storedHash) {
							return errTurnConflict
						}
					}
					if in.RetryFailed && oldStatus == "failed" {
						err = retryFailedTurn(c, tx, reader, work, session.ID, in.ID)
						enqueued = err == nil
						return err
					}
					return nil
				}
				if in.ContextKind != "" || question != in.Question || (in.Chapter != "" && oldChapter != in.Chapter) ||
					((in.Chapter != "" || in.Scene != "") && oldScene != in.Scene) {
					return errTurnConflict
				}
				return nil
			}
		}

		chapter, scene := in.Chapter, in.Scene
		kind := exploreKind(in, session.ContextKind)
		if in.ContextKind == "" && chapter == "" && scene == "" {
			chapter, scene = session.Chapter, session.Scene
		}
		var version int64
		var err error
		if guide != nil && chapter == guide.Chapter.Slug && scene == "" && kind == "chapter" {
			version, err = guide.version(ctx, tx)
		} else {
			guide = nil
			version, chapter, err = domain.ResolveVersion(ctx, tx, work, chapter, scene)
			if errors.Is(err, pgx.ErrNoRows) && guideErr != nil {
				return guideErr
			}
		}
		if err != nil {
			return err
		}
		if submit {
			var anchor string
			var members json.RawMessage
			var setID *int64
			if guide != nil {
				members = guide.frozen()
			} else {
				if scene == "" {
					err := tx.QueryRow(ctx, q.Exploration["ReadAnchor"], reader, work, chapter, version).Scan(&anchor)
					if err != nil && !errors.Is(err, pgx.ErrNoRows) {
						return err
					}
				}
				err = tx.QueryRow(ctx, q.Exploration["FrozenExploreScope"], version, work, chapter, scene).Scan(&members)
				if err != nil {
					return err
				}
				err = tx.QueryRow(ctx, packs.ActiveSet, version).Scan(&setID)
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
			}
			var creditPeriod *time.Time
			if c.GetBool("guest") {
				if err := readerquota.CheckGuestTurn(ctx, tx, reader); err != nil {
					return err
				}
			} else {
				if err := readerquota.Reserve(ctx, tx, reader); err != nil {
					return err
				}
				period, err := readerquota.CreditPeriod(ctx, tx, reader)
				if err != nil {
					return err
				}
				creditPeriod = &period
			}
			var run string
			err = tx.QueryRow(ctx, q.Exploration["Submit"], reader, work, session.ID, in.ID, in.Question, chapter, scene, version,
				anchor, companion.PolicyVersion, hash[:], chapter, scene, members, creditPeriod, setID, kind, responseLocale).Scan(&run)
			if errors.Is(err, pgx.ErrNoRows) {
				return errTurnConflict
			}
			if err != nil {
				return err
			}
			if c.GetBool("guest") {
				if err := reserveGuestTurn(ctx, tx, c, &run); err != nil {
					return err
				}
			}
			enqueued = true
		}
		_, err = tx.Exec(ctx, q.Exploration["Position"], reader, work, session.ID, chapter, scene, kind)
		return err
	})
	if guestFailure(c, err) {
		return
	}
	if errors.Is(err, readerquota.ErrExhausted) {
		fail(c, 429, "今天的对话次数已用完，北京时间零点恢复。")
		return
	}
	if errors.Is(err, readerquota.ErrCreditsExhausted) {
		fail(c, http.StatusPaymentRequired, "本期可用积分不足。正在生成的内容会暂占积分，可在「我的」查看余额。")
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

// Called under the original session lock, after checking the request hash.
func retryFailedTurn(c *gin.Context, tx pgx.Tx, reader, work, session, id string) error {
	ctx := c.Request.Context()
	var period *time.Time
	if c.GetBool("guest") {
		// The database releases a failed guest slot, so recheck the trial limit and IP budget.
		if err := readerquota.CheckGuestTurn(ctx, tx, reader); err != nil {
			return err
		}
	} else {
		// The daily turn was already counted. Only check the outstanding credit hold.
		current, err := readerquota.CreditPeriod(ctx, tx, reader)
		if err != nil {
			return err
		}
		period = &current
	}
	var run string
	err := tx.QueryRow(ctx, q.Exploration["RetryFailed"], reader, work, session, id, companion.PolicyVersion, period).Scan(&run)
	if errors.Is(err, pgx.ErrNoRows) {
		return errTurnConflict
	}
	if err == nil && c.GetBool("guest") {
		return reserveGuestTurn(ctx, tx, c, &run)
	}
	return err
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
		if s.runtime != nil {
			s.runtime.cancelRun(run)
			s.runtime.stream.wake(run)
		}
	}
	s.respondExploreState(c, session.ID)
}
