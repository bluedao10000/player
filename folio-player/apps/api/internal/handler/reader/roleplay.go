package reader

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"anime-agent/api/internal/config"
	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/aiprovider"
	"anime-agent/api/internal/service/modelusage"
	account "anime-agent/api/internal/service/reader"
	"anime-agent/api/internal/service/readerquota"
	"folio.local/agent/roleplay"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var (
	errRoleplayUnwatched = errors.New("episode watch not confirmed")
	errRoleplayRevision  = errors.New("roleplay revision changed")
	errRoleplayBusy      = errors.New("roleplay service busy")
	roleplaySlots        = make(chan struct{}, 4)
	roleplayContentHTTP  = http.Client{
		Timeout: 3500 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
)

type roleplaySession struct {
	ID              string                `json:"id"`
	Scene           string                `json:"scene"`
	Revision        int64                 `json:"revision"`
	State           roleplay.State        `json:"state"`
	Entry           *roleplay.Entry       `json:"entry,omitempty"`
	Opening         string                `json:"opening,omitempty"`
	Evidence        []roleplay.Evidence   `json:"evidence,omitempty"`
	Predictions     []roleplay.Prediction `json:"predictions,omitempty"`
	RevisionChanged bool                  `json:"revisionChanged"`
	RerollAvailable bool                  `json:"rerollAvailable,omitempty"`
}

type roleplayTurnRequest struct {
	roleplay.Input
	Locale   json.RawMessage `json:"locale,omitempty"`
	TargetID string          `json:"targetId,omitempty"`
}

type roleplayEpisode struct {
	Title     string               `json:"title,omitempty"`
	Episode   int                  `json:"episode"`
	Status    string               `json:"status"`
	Watched   bool                 `json:"watched"`
	Revision  int64                `json:"revision,omitempty"`
	Entries   []roleplaySceneEntry `json:"entries,omitempty"`
	Editorial *roleplay.Editorial  `json:"editorial,omitempty"`
	Sessions  []roleplaySummary    `json:"sessions,omitempty"`
}

type roleplaySceneEntry struct {
	roleplay.Entry
	Opening string `json:"opening,omitempty"`
}

type roleplaySummary struct {
	ID        string `json:"id"`
	Scene     string `json:"scene"`
	Resumable bool   `json:"resumable"`
}

func (s service) roleplayRoutes(g *gin.RouterGroup) {
	group := g.Group("/roleplay/:work/:chapter")
	group.GET("", s.roleplayEpisode)
	group.POST("/confirm", s.confirmRoleplayWatch)
	group.POST("/sessions", s.createRoleplaySession)
	group.GET("/sessions/:session", s.readRoleplaySession)
	group.POST("/sessions/:session", s.writeRoleplayTurn)
}

type roleplayScope struct {
	reader, work, chapter, region string
}

func (p roleplayScope) args() []any { return []any{p.reader, p.work, p.chapter} }

func characterScope(c *gin.Context) roleplayScope {
	region := "cn"
	if strings.HasPrefix(c.FullPath(), "/api/v1/global-reader/") || account.Global(c.Request.Context()) {
		region = "global"
	}
	return roleplayScope{c.GetString("reader"), c.Param("work"), c.Param("chapter"), region}
}

func (p roleplayScope) publication(ctx context.Context) (roleplay.Publication, error) {
	var publication roleplay.Publication
	if err := p.fetchPublication(ctx, false, &publication); err != nil {
		return roleplay.Publication{}, err
	}
	return publication, p.checkPublication(publication)
}

func (p roleplayScope) progress(ctx context.Context) (episodeProgress, error) {
	var progress episodeProgress
	if err := p.fetchPublication(ctx, true, &progress); err != nil {
		return episodeProgress{}, err
	}
	if progress.GuessesClosed == nil {
		return episodeProgress{}, errProgressContentUnavailable
	}
	return progress, p.checkPublication(progress.Publication)
}

func (p roleplayScope) checkPublication(publication roleplay.Publication) error {
	if publication.Work != p.work || publication.Chapter != p.chapter || publication.Episode < 1 ||
		publication.Revision < 1 || publication.Regions[p.region].IsZero() {
		return roleplay.ErrPublicationUnavailable
	}
	return nil
}

func (p roleplayScope) fetchPublication(ctx context.Context, progress bool, result any) error {
	token := strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN"))
	origin := config.RoleplayContentOrigin()
	if origin == nil && os.Getenv("ROLEPLAY_CONTENT_API_URL") == "" && os.Getenv("CONTENT_API_URL") == "" && strings.HasPrefix(p.chapter, "episode-") {
		origin = config.OpsChapterOrigin()
	}
	if origin == nil || token == "" || !roleplay.ValidSlug(p.work) || !roleplay.ValidSlug(p.chapter) ||
		!config.RoleplayEpisodeEnabled(p.work, p.chapter) {
		return roleplay.ErrPublicationUnavailable
	}
	target := origin.JoinPath("api", "v1", "knowledge", "worlds", p.work, "episodes", p.chapter, "roleplay")
	query := url.Values{"region": {p.region}}
	if progress {
		query.Set("readerProgress", "1")
	}
	target.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Cache-Control", "no-cache")
	response, err := roleplayContentHTTP.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return roleplay.ErrPublicationUnavailable
	}
	if response.StatusCode != http.StatusOK {
		return errors.New("roleplay content service unavailable")
	}
	return json.NewDecoder(io.LimitReader(response.Body, 512<<10)).Decode(result)
}

func roleplayFailure(c *gin.Context, err error) {
	if guestFailure(c, err) {
		return
	}
	status, code, message := http.StatusServiceUnavailable, "unavailable", "角色对话暂时不可用，请稍后再试。"
	switch {
	case errors.Is(err, roleplay.ErrPublicationUnavailable), errors.Is(err, pgx.ErrNoRows):
		status, code, message = http.StatusNotFound, "not_available", "这集角色场景暂未开放。"
	case errors.Is(err, roleplay.ErrInvalidTurn):
		status, code, message = http.StatusBadRequest, "invalid_request", "请检查角色场景和对话内容。"
	case errors.Is(err, errRoleplayUnwatched):
		status, code, message = http.StatusForbidden, "watch_required", "请先确认已看完这一集。"
	case errors.Is(err, errGuessClosed):
		status, code, message = http.StatusConflict, "guess_closed", "这一集的猜想已截止。"
	case errors.Is(err, errRoleplayRevision):
		status, code, message = http.StatusConflict, "revision_changed", "这个场景已有调整。请返回本集选择场景。"
	case errors.Is(err, roleplay.ErrPaused):
		status, code, message = http.StatusConflict, "paused", "请先选择继续角色对话。"
	case errors.Is(err, roleplay.ErrRerollUnavailable):
		status, code, message = http.StatusConflict, "reroll_unavailable", "这条回复已无法重刷。"
	case errors.Is(err, roleplay.ErrRerollSameReply):
		status, code, message = http.StatusServiceUnavailable, "reroll_same_reply", "这次生成了同样的回复，可以再试一次。"
	case errors.Is(err, errTurnConflict), errors.Is(err, errRoleplayBusy):
		status, code, message = http.StatusConflict, "turn_in_progress", "正在处理这段对话，请稍后再试。"
	case errors.Is(err, readerquota.ErrCreditsExhausted):
		status, code, message = http.StatusPaymentRequired, "credits_exhausted", "本期可用积分不足。"
	case errors.Is(err, readerquota.ErrExhausted):
		status, code, message = http.StatusTooManyRequests, "quota_exhausted", "今天的对话次数已用完。"
	default:
		log.Printf("roleplay unavailable: %v", err)
	}
	c.AbortWithStatusJSON(status, gin.H{"code": code, "error": message})
}

func (p roleplayScope) publicStatus(publication roleplay.Publication) string {
	if publication.Aired(p.region, time.Now()) {
		return "aired"
	}
	return "scheduled"
}

func (s service) roleplayStatus(c *gin.Context) {
	characters, scoped := c.GetQueryArray("character")
	if scoped && (len(characters) != 1 || !roleplay.ValidSlug(characters[0])) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	scope := characterScope(c)
	publication, err := scope.readerPublication(c.Request.Context(), s.db)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	airing := scope.publicStatus(publication)
	status := gin.H{"episode": publication.Episode, "status": airing, "revision": publication.Revision}
	if scoped {
		status["characterAvailable"] = airing == "aired" && slices.ContainsFunc(publication.Scenes, func(scene roleplay.Scene) bool {
			return roleplay.ValidSlug(scene.ID) && scene.Character == characters[0]
		})
	}
	if publication.Title != "" {
		status["title"] = publication.Title
	}
	c.JSON(http.StatusOK, status)
}

func (s service) roleplayEpisode(c *gin.Context) {
	if expected := c.GetHeader("X-Reader-ID"); expected != "" && expected != c.GetString("reader") {
		fail(c, http.StatusConflict, "你切换了登录账户，请刷新后再试。")
		return
	}
	ctx, scope := c.Request.Context(), characterScope(c)
	publication, err := scope.readerPublication(ctx, s.db)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	s.respondRoleplayEpisode(c, scope, publication, true)
}

func (s service) respondRoleplayEpisode(c *gin.Context, scope roleplayScope, publication roleplay.Publication, rememberFollowups bool) {
	ctx := c.Request.Context()
	response := roleplayEpisode{Title: publication.Title, Episode: publication.Episode, Status: scope.publicStatus(publication)}
	if response.Status == "aired" {
		if err := s.db.QueryRow(ctx, q.CheckEpisodeWatched, scope.args()...).Scan(&response.Watched); err != nil {
			roleplayFailure(c, err)
			return
		}
	}
	if response.Watched {
		response.Revision = publication.Revision
		for _, scene := range publication.Scenes {
			response.Entries = append(response.Entries, roleplaySceneEntry{Entry: scene.Entry(), Opening: scene.Opening})
		}
		editorial := publication.ReaderEditorial()
		editorial.Followups = scope.visibleFollowups(editorial.Followups)
		if c.Request.Method == http.MethodGet && c.Query("history") == "1" {
			editorial.Followups = nil
		}
		if rememberFollowups && !c.GetBool("guest") && nativeProgressSite(c) && len(editorial.Followups) > 0 {
			err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, q.LockEpisodeProgress, scope.reader, scope.work); err != nil {
					return err
				}
				latest, err := scope.readerPublication(ctx, tx)
				if err != nil {
					return err
				}
				if latest.Revision != publication.Revision || !latest.Aired(scope.region, time.Now()) {
					return errRoleplayRevision
				}
				editorial.Followups = scope.visibleFollowups(latest.ReaderEditorial().Followups)
				return scope.rememberFollowups(ctx, tx, editorial.Followups)
			})
			if err != nil {
				roleplayFailure(c, err)
				return
			}
		}
		response.Editorial = &editorial
		rows, err := s.db.Query(ctx, q.ListRoleplaySessions, append(scope.args(), publication.Revision)...)
		if err != nil {
			roleplayFailure(c, err)
			return
		}
		response.Sessions, err = pgx.CollectRows(rows, pgx.RowToStructByPos[roleplaySummary])
		if err != nil {
			roleplayFailure(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, response)
}

func (s service) confirmRoleplayWatch(c *gin.Context) {
	var input struct {
		Watched          bool   `json:"watched"`
		ExpectedRevision *int64 `json:"expectedRevision"`
		ExpectedEpisode  *int   `json:"expectedEpisode"`
	}
	if c.ShouldBindJSON(&input) != nil || !input.Watched || !validExpectedRoleplayRevision(input.ExpectedRevision) ||
		(input.ExpectedEpisode != nil && *input.ExpectedEpisode < 1) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	ctx, scope := c.Request.Context(), characterScope(c)
	var publication roleplay.Publication
	remember := !c.GetBool("guest") && nativeProgressSite(c)
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if remember {
			if _, err := tx.Exec(ctx, q.LockEpisodeProgress, scope.reader, scope.work); err != nil {
				return err
			}
		}
		var err error
		publication, err = scope.readerPublication(ctx, tx)
		if err != nil {
			return err
		}
		if (input.ExpectedRevision != nil && publication.Revision != *input.ExpectedRevision) ||
			(input.ExpectedEpisode != nil && publication.Episode != *input.ExpectedEpisode) {
			return errRoleplayRevision
		}
		if !publication.Aired(scope.region, time.Now()) {
			return roleplay.ErrPublicationUnavailable
		}
		if _, err := tx.Exec(ctx, q.ConfirmEpisodeWatched, scope.args()...); err != nil {
			return err
		}
		if remember {
			followups := scope.visibleFollowups(publication.Editorial.Followups)
			return scope.rememberFollowups(ctx, tx, followups)
		}
		return nil
	})
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	s.respondRoleplayEpisode(c, scope, publication, false)
}

func validExpectedRoleplayRevision(revision *int64) bool {
	return revision == nil || (*revision > 0 && *revision <= (1<<53)-1)
}

func (s service) createRoleplaySession(c *gin.Context) {
	var input struct {
		ID                string `json:"id"`
		Scene             string `json:"scene"`
		ReaderIdentity    string `json:"readerIdentity"`
		ExpectedRevision  *int64 `json:"expectedRevision"`
		ExpectedCharacter string `json:"expectedCharacter"`
	}
	if c.ShouldBindJSON(&input) != nil || !uuid4.MatchString(input.ID) || !roleplay.ValidSlug(input.Scene) ||
		!validExpectedRoleplayRevision(input.ExpectedRevision) ||
		(input.ExpectedCharacter != "" && !roleplay.ValidSlug(input.ExpectedCharacter)) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	ctx, scope := c.Request.Context(), characterScope(c)
	args := append(scope.args(), input.ID)
	var session roleplaySession
	var publication roleplay.Publication
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var err error
		publication, err = scope.readerPublication(ctx, tx)
		if err != nil {
			return err
		}
		if input.ExpectedRevision != nil && publication.Revision != *input.ExpectedRevision {
			return errRoleplayRevision
		}
		scene, found := publication.Scene(input.Scene)
		if input.ExpectedCharacter != "" && (!found || scene.Character != input.ExpectedCharacter) {
			return errRoleplayRevision
		}
		if !publication.Aired(scope.region, time.Now()) || !found || scene.ReaderIdentity != input.ReaderIdentity {
			return roleplay.ErrPublicationUnavailable
		}
		var watched bool
		if err := tx.QueryRow(ctx, q.CheckEpisodeWatched, scope.args()...).Scan(&watched); err != nil {
			return err
		}
		if !watched {
			return errRoleplayUnwatched
		}
		if _, err := tx.Exec(ctx, q.CreateRoleplaySession, append(args, scene.ID, publication.Revision)...); err != nil {
			return err
		}
		session.ID = input.ID
		if err := tx.QueryRow(ctx, q.FindRoleplaySession, args...).Scan(&session.Scene, &session.Revision, &session.State); err != nil {
			return err
		}
		if session.Scene != scene.ID || session.Revision != publication.Revision {
			return errTurnConflict
		}
		return nil
	})
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	session.present(scope, publication)
	c.JSON(http.StatusOK, session)
}

func (s *roleplaySession) present(scope roleplayScope, publication roleplay.Publication) {
	scene, ok := publication.Scene(s.Scene)
	if !ok || s.Revision != publication.Revision || !publication.Aired(scope.region, time.Now()) {
		s.RevisionChanged = true
		return
	}
	entry := scene.Entry()
	s.Entry, s.Opening = &entry, scene.Opening
	s.RerollAvailable = scope.region == "cn" && uuid4.MatchString(s.State.RerollTarget())
	// These anchors are already scoped to this watched, current publication.
	// A read-only aside must not pause the session or add a verification turn.
	s.Evidence = publication.ReaderEvidence(scene.Evidence)
	if s.State.Mode == roleplay.Analysis {
		s.Predictions = scene.Predictions
	}
}

func (s service) readRoleplaySession(c *gin.Context) {
	ctx, scope := c.Request.Context(), characterScope(c)
	session := roleplaySession{ID: c.Param("session")}
	if !uuid4.MatchString(session.ID) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	history := c.Query("history") == "1"
	if history {
		if !privateProgressReader(c) {
			return
		}
		var watched bool
		if err := s.db.QueryRow(ctx, q.CheckEpisodeWatched, scope.args()...).Scan(&watched); err != nil {
			roleplayFailure(c, err)
			return
		}
		if !watched {
			roleplayFailure(c, errRoleplayUnwatched)
			return
		}
	}
	err := s.db.QueryRow(ctx, q.FindRoleplaySession, append(scope.args(), session.ID)...).Scan(&session.Scene, &session.Revision, &session.State)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	publication, err := scope.readerPublication(ctx, s.db)
	if err != nil && !errors.Is(err, roleplay.ErrPublicationUnavailable) {
		roleplayFailure(c, err)
		return
	}
	session.present(scope, publication)
	if history && session.RevisionChanged {
		roleplayFailure(c, errRoleplayRevision)
		return
	}
	c.JSON(http.StatusOK, session)
}

func (s service) writeRoleplayTurn(c *gin.Context) {
	session := roleplaySession{ID: c.Param("session")}
	var input roleplayTurnRequest
	if c.ShouldBindJSON(&input) != nil || !uuid4.MatchString(session.ID) || !uuid4.MatchString(input.ID) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	input.Text = strings.TrimSpace(input.Text)
	locale := explorationResponseLocale(input.Locale)
	reroll := input.Action == roleplay.Reroll
	if locale == "" || !input.valid() {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	if reroll && !privateProgressReader(c) {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 35*time.Second)
	defer cancel()
	scope := characterScope(c)
	intent := input.Intent()
	if intent == roleplay.Speak {
		select {
		case roleplaySlots <- struct{}{}:
			defer func() { <-roleplaySlots }()
		default:
			roleplayFailure(c, errRoleplayBusy)
			return
		}
	}
	var publication roleplay.Publication
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.LockReader, scope.reader); err != nil {
			return err
		}
		if reroll {
			var watched bool
			if err := tx.QueryRow(ctx, q.CheckEpisodeWatched, scope.args()...).Scan(&watched); err != nil {
				return err
			}
			if !watched {
				return errRoleplayUnwatched
			}
		}
		args := append(scope.args(), session.ID)
		if err := tx.QueryRow(ctx, q.LockRoleplaySession, args...).Scan(&session.Scene, &session.Revision, &session.State); err != nil {
			return err
		}
		var err error
		publication, err = scope.readerPublication(ctx, tx)
		if err != nil {
			return err
		}
		scene, found := publication.Scene(session.Scene)
		if session.Revision != publication.Revision || !found || !publication.Aired(scope.region, time.Now()) {
			return errRoleplayRevision
		}
		if replayed, err := input.replay(session.State, locale); replayed || err != nil {
			return err
		}
		if reroll {
			if session.State.RerollTarget() != input.TargetID {
				return roleplay.ErrRerollUnavailable
			}
			select {
			case roleplaySlots <- struct{}{}:
				defer func() { <-roleplaySlots }()
			default:
				return errRoleplayBusy
			}
		}
		if input.Recommended && scene.Prompt != input.Text {
			return roleplay.ErrInvalidTurn
		}
		var model roleplay.Model
		var period time.Time
		if reroll || (intent == roleplay.Speak && session.State.Mode == roleplay.Acting) {
			if c.GetBool("guest") {
				if err := readerquota.CheckGuestTurn(ctx, tx, scope.reader); err != nil {
					return err
				}
				if err := reserveGuestTurn(ctx, tx, c, nil); err != nil {
					return err
				}
			} else {
				if err := readerquota.Reserve(ctx, tx, scope.reader); err != nil {
					return err
				}
				var err error
				period, err = readerquota.CreditPeriod(ctx, tx, scope.reader)
				if err != nil {
					return err
				}
			}
			provider, err := aiprovider.CompanionConfig()
			if err != nil {
				return err
			}
			provider.Purpose, provider.Subject = "content", "roleplay/"+input.ID
			provider.Record = func(ctx context.Context, event modelusage.Event) error {
				return modelusage.Save(ctx, s.db, event)
			}
			model = streamRoleplay(provider)
		}
		var next roleplay.State
		if reroll {
			next, err = roleplay.RerollReply(ctx, model, scene, session.State, input.TargetID, input.ID)
		} else {
			next, err = roleplay.Turn(ctx, model, scene, session.State, input.Input, locale)
		}
		if err != nil {
			return err
		}
		latest, err := scope.readerPublication(ctx, tx)
		if err != nil {
			return err
		}
		if _, found := latest.Scene(session.Scene); latest.Revision != session.Revision || !found || !latest.Aired(scope.region, time.Now()) {
			return errRoleplayRevision
		}
		session.State = next
		if _, err := tx.Exec(ctx, q.SaveRoleplayTurn, append(args, next)...); err != nil {
			return err
		}
		if !period.IsZero() {
			_, err = tx.Exec(ctx, q.ChargeRoleplayTurn, scope.reader, period)
		}
		return err
	})
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	session.present(scope, publication)
	c.JSON(http.StatusOK, session)
}

func (r roleplayTurnRequest) valid() bool {
	if r.Action == roleplay.Reroll {
		return uuid4.MatchString(r.TargetID) && r.TargetID != r.ID && r.Text == "" && !r.Recommended
	}
	return r.TargetID == "" && r.Validate() == nil
}

func (r roleplayTurnRequest) replay(state roleplay.State, locale string) (bool, error) {
	for _, turn := range state.Turns {
		if r.Action == roleplay.Reroll {
			if turn.RerollID == r.ID && turn.ID == r.TargetID {
				return true, nil
			}
			if turn.RerollID == r.ID || turn.ID == r.ID {
				return false, roleplay.ErrRerollUnavailable
			}
			continue
		}
		if turn.ID == r.ID && turn.Input == r.Input && turn.Locale == locale {
			return true, nil
		}
		if turn.ID == r.ID || turn.RerollID == r.ID {
			return false, errTurnConflict
		}
	}
	return false, nil
}

func streamRoleplay(provider aiprovider.Client) roleplay.ModelFunc {
	return func(ctx context.Context, instructions, prompt string) (string, error) {
		var answer strings.Builder
		err := provider.Stream(ctx, instructions, prompt, func(delta string) error {
			if answer.Len()+len(delta) > 8192 {
				return errors.New("roleplay reply exceeds limit")
			}
			_, err := answer.WriteString(delta)
			return err
		})
		return answer.String(), err
	}
}
