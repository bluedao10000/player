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
	"strings"
	"time"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content"
	"folio.local/apps/api/internal/config"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/modelusage"
	"folio.local/apps/api/internal/service/readerquota"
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
	ID              string              `json:"id"`
	Scene           string              `json:"scene"`
	Revision        int64               `json:"revision"`
	State           roleplay.State      `json:"state"`
	Entry           *roleplay.Entry     `json:"entry,omitempty"`
	Opening         string              `json:"opening,omitempty"`
	Evidence        []roleplay.Evidence `json:"evidence,omitempty"`
	RevisionChanged bool                `json:"revisionChanged"`
	RerollAvailable bool                `json:"rerollAvailable,omitempty"`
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
	reader, work, chapter string
}

func (p roleplayScope) args() []any { return []any{p.reader, p.work, p.chapter} }

func characterScope(c *gin.Context) roleplayScope {
	return roleplayScope{c.GetString("reader"), c.Param("work"), c.Param("chapter")}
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
		publication.Revision < 1 || publication.Regions["cn"].IsZero() {
		return roleplay.ErrPublicationUnavailable
	}
	return nil
}

func (p roleplayScope) fetchPublication(ctx context.Context, progress bool, result any) error {
	token := strings.TrimSpace(os.Getenv("CONTENT_ROLEPLAY_TOKEN"))
	if token == "" || !roleplay.ValidSlug(p.work) || !roleplay.ValidSlug(p.chapter) ||
		!config.RoleplayEpisodeEnabled(p.work, p.chapter) {
		return roleplay.ErrPublicationUnavailable
	}
	if reader := content.ForRoute(ctx, content.Roleplay); reader != nil {
		ctx, cancel := context.WithTimeout(ctx, roleplayContentHTTP.Timeout)
		defer cancel()
		body, err := reader.Roleplay(ctx, token, p.work, p.chapter, progress)
		if errors.Is(err, pgx.ErrNoRows) {
			return roleplay.ErrPublicationUnavailable
		}
		if err != nil {
			return err
		}
		if len(body) > 512<<10 {
			return errors.New("roleplay publication too large")
		}
		return json.Unmarshal(body, result)
	}
	origin := config.RoleplayContentOrigin()
	if origin == nil && os.Getenv("ROLEPLAY_CONTENT_API_URL") == "" && os.Getenv("CONTENT_API_URL") == "" && strings.HasPrefix(p.chapter, "episode-") {
		origin = config.OpsChapterOrigin()
	}
	if origin == nil {
		return roleplay.ErrPublicationUnavailable
	}
	target := origin.JoinPath("api", "v1", "knowledge", "worlds", p.work, "episodes", p.chapter, "roleplay")
	query := url.Values{"region": {"cn"}}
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
	case errors.Is(err, roleplay.ErrEnded):
		status, code, message = http.StatusConflict, "ended", "这段对话已结束。"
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

func publicStatus(publication roleplay.Publication) string {
	if publication.Aired("cn", time.Now()) {
		return "aired"
	}
	return "scheduled"
}

func (s service) roleplayStatus(c *gin.Context) {
	characters, scoped := c.GetQueryArray("character")
	group, batch := c.GetQueryArray("characters")
	if scoped && (batch || len(characters) != 1 || !roleplay.ValidSlug(characters[0])) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	if batch {
		if len(group) != 1 || strings.Count(group[0], ",") >= 100 {
			roleplayFailure(c, roleplay.ErrInvalidTurn)
			return
		}
		characters = strings.Split(group[0], ",")
		for _, slug := range characters {
			if !roleplay.ValidSlug(slug) {
				roleplayFailure(c, roleplay.ErrInvalidTurn)
				return
			}
		}
	}
	scope := characterScope(c)
	publication, err := scope.readerPublication(c.Request.Context(), s.db)
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	airing := publicStatus(publication)
	status := gin.H{"episode": publication.Episode, "status": airing, "revision": publication.Revision}
	// Only report availability for characters the caller already knows.
	if scoped || batch {
		available := make(map[string]bool)
		if airing == "aired" {
			for _, scene := range publication.Scenes {
				if roleplay.ValidSlug(scene.ID) {
					available[scene.Character] = true
				}
			}
		}
		if scoped {
			status["characterAvailable"] = available[characters[0]]
		} else {
			matches := make([]string, 0)
			for _, slug := range characters {
				if available[slug] {
					matches = append(matches, slug)
					delete(available, slug)
				}
			}
			status["characters"] = matches
		}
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
	response := roleplayEpisode{Title: publication.Title, Episode: publication.Episode, Status: publicStatus(publication)}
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
		if rememberFollowups && !c.GetBool("guest") && len(editorial.Followups) > 0 {
			err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, q.LockEpisodeProgress, scope.reader, scope.work); err != nil {
					return err
				}
				latest, err := scope.readerPublication(ctx, tx)
				if err != nil {
					return err
				}
				if latest.Revision != publication.Revision || !latest.Aired("cn", time.Now()) {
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
	remember := !c.GetBool("guest")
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
		if !publication.Aired("cn", time.Now()) {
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
		if !publication.Aired("cn", time.Now()) || !found || scene.ReaderIdentity != input.ReaderIdentity {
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
	session.present(publication)
	c.JSON(http.StatusOK, session)
}

func (s *roleplaySession) present(publication roleplay.Publication) {
	// Earlier sessions could pause mid-conversation. Only an explicit exit is final.
	if s.State.Mode != roleplay.Ended {
		s.State.Mode = roleplay.Acting
	}
	scene, ok := publication.Scene(s.Scene)
	if !ok || s.Revision != publication.Revision || !publication.Aired("cn", time.Now()) {
		s.RevisionChanged = true
		return
	}
	entry := scene.Entry()
	s.Entry, s.Opening = &entry, scene.Opening
	s.RerollAvailable = uuid4.MatchString(s.State.RerollTarget())
	s.Evidence = publication.ReaderEvidence(scene.Evidence)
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
	session.present(publication)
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
		if session.Revision != publication.Revision || !found || !publication.Aired("cn", time.Now()) {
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
		var canaryMatch *harnessCanaryMatch
		var period time.Time
		if reroll || (intent == roleplay.Speak && session.State.Mode != roleplay.Ended) {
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
			if match, ok := resolveHarnessCanary(harnessFamilyRoleplay, provider.Model, session.ID); ok {
				canaryMatch = &match
				model = wrapRoleplayCanaryModel(model, match.Suffix)
			}
		}
		var next roleplay.State
		if reroll {
			next, err = roleplay.RerollReply(ctx, model, scene, session.State, input.TargetID, input.ID)
		} else {
			next, err = roleplay.Turn(ctx, model, scene, session.State, input.Input, locale)
		}
		if canaryMatch != nil {
			emitHarnessTurnLog(*canaryMatch, classifyHarnessOutcome(ctx, err, ""))
		}
		if err != nil {
			return err
		}
		latest, err := scope.readerPublication(ctx, tx)
		if err != nil {
			return err
		}
		if _, found := latest.Scene(session.Scene); latest.Revision != session.Revision || !found || !latest.Aired("cn", time.Now()) {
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
	session.present(publication)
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
				return roleplay.ErrReplyTooLong
			}
			_, err := answer.WriteString(delta)
			return err
		})
		return answer.String(), err
	}
}
