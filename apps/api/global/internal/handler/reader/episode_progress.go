package reader

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"folio.local/apps/agent/compat/global/roleplay"
	"folio.local/apps/api/content"
	"folio.local/apps/api/global/internal/config"
	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var (
	errGuessClosed                = errors.New("the episode guess is closed")
	errProgressContentUnavailable = errors.New("the content service did not provide episode progression")
)

type episodeProgress struct {
	Publication   roleplay.Publication `json:"publication"`
	GuessesClosed *bool                `json:"guessesClosed"`
}

type episodeGuess struct {
	Revision        int64  `json:"revision"`
	PredictionIndex int    `json:"predictionIndex"`
	Note            string `json:"note,omitempty"`
}

type episodeReveal struct {
	SourceChapter   string              `json:"sourceChapter"`
	SourceRevision  int64               `json:"sourceRevision"`
	PredictionIndex int                 `json:"predictionIndex"`
	Title           string              `json:"title"`
	MyNote          string              `json:"myNote,omitempty"`
	Outcome         string              `json:"outcome"`
	Reason          string              `json:"reason"`
	Evidence        []roleplay.Evidence `json:"evidence"`
}

func (s service) episodeProgressRoutes(g *gin.RouterGroup) {
	g.GET("/weekly-follows", s.weeklyFollows)
	g.POST("/weekly-follows", s.setWeeklyFollow)
	group := g.Group("/roleplay/:work/:chapter")
	group.GET("/guess", s.getEpisodeGuess)
	group.POST("/guess", s.setEpisodeGuess)
	group.GET("/reveal", s.revealEpisode)
}

func nativeProgressSite(c *gin.Context) bool {
	return strings.HasPrefix(c.FullPath(), "/api/v1/global-reader/") == (characterScope(c).region == "global")
}

func privateProgressReader(c *gin.Context) bool {
	if !nativeProgressSite(c) {
		c.AbortWithStatus(http.StatusNotFound)
		return false
	}
	if expected := c.GetHeader("X-Reader-ID"); expected != "" && expected != c.GetString("reader") {
		fail(c, http.StatusConflict, "你切换了登录账户，请刷新后再试。")
		return false
	}
	return true
}

func (s service) weeklyFollows(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	if !config.WeeklyEnabled() {
		unavailable(c)
		return
	}
	var works []string
	if err := s.db.QueryRow(c.Request.Context(), q.ListFollowedWorks, c.GetString("reader")).Scan(&works); err != nil {
		unavailable(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"works": works})
}

func (s service) setWeeklyFollow(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	if !config.WeeklyEnabled() {
		unavailable(c)
		return
	}
	var input struct {
		Work      string `json:"work"`
		Following *bool  `json:"following"`
	}
	if c.ShouldBindJSON(&input) != nil || input.Following == nil || !roleplay.ValidSlug(input.Work) {
		fail(c, http.StatusBadRequest, "请提供有效的作品和追番状态。")
		return
	}
	ctx := c.Request.Context()
	action := q.UnfollowWork
	if *input.Following {
		if status := weeklyFollowAvailability(ctx, input.Work); status != http.StatusOK {
			fail(c, status, "这部作品暂不可追番。")
			return
		}
		action = q.FollowWork
	}
	reader := c.GetString("reader")
	var works []string
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.LockEpisodeProgress, reader, ""); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, action, reader, input.Work); err != nil {
			return err
		}
		return tx.QueryRow(ctx, q.ListFollowedWorks, reader).Scan(&works)
	})
	if err != nil {
		unavailable(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"works": works})
}

func weeklyFollowAvailability(ctx context.Context, work string) int {
	pilot := config.WeeklyPilotWorks()
	if len(pilot) > 0 && !pilot[work] {
		return http.StatusNotFound
	}
	if reader := content.ForRoute(ctx, content.Weekly); reader != nil {
		ctx, cancel := context.WithTimeout(ctx, roleplayContentHTTP.Timeout)
		defer cancel()
		exists, err := reader.WorldExists(ctx, work)
		if err != nil {
			return http.StatusServiceUnavailable
		}
		if !exists {
			return http.StatusNotFound
		}
		return http.StatusOK
	}
	origin := config.WeeklyContentOrigin()
	if origin == nil {
		return http.StatusServiceUnavailable
	}
	target := origin.JoinPath("api", "v1", "knowledge", "worlds", work)
	if GlobalMode() {
		target.RawQuery = "region=global"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodHead, target.String(), nil)
	if err != nil {
		return http.StatusServiceUnavailable
	}
	request.Header.Set("Cache-Control", "no-cache")
	response, err := roleplayContentHTTP.Do(request)
	if err != nil {
		return http.StatusServiceUnavailable
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK, http.StatusNotFound:
		return response.StatusCode
	default:
		return http.StatusServiceUnavailable
	}
}

func (s service) getEpisodeGuess(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	ctx, scope := c.Request.Context(), characterScope(c)
	var guess *episodeGuess
	var closed bool
	err := s.withWatchedProgress(ctx, scope, func(tx pgx.Tx, progress episodeProgress) error {
		if err := tx.QueryRow(ctx, q.EpisodeGuessLocked, scope.args()...).Scan(&closed); err != nil {
			return err
		}
		closed = closed || *progress.GuessesClosed
		var saved episodeGuess
		err := tx.QueryRow(ctx, q.GetEpisodeGuess, append(scope.args(), progress.Publication.Revision)...).
			Scan(&saved.Revision, &saved.PredictionIndex, &saved.Note)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err == nil {
			guess = &saved
		}
		return err
	})
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"guess": guess, "closed": closed})
}

func (s service) setEpisodeGuess(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	var input struct {
		Revision        int64  `json:"revision"`
		PredictionIndex *int   `json:"predictionIndex"`
		Note            string `json:"note"`
	}
	if c.ShouldBindJSON(&input) != nil || input.Revision < 1 || input.PredictionIndex == nil ||
		*input.PredictionIndex < 0 || utf8.RuneCountInString(input.Note) > 300 || strings.ContainsRune(input.Note, 0) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	ctx, scope := c.Request.Context(), characterScope(c)
	guess := episodeGuess{input.Revision, *input.PredictionIndex, strings.TrimSpace(input.Note)}
	err := s.withWatchedProgress(ctx, scope, func(tx pgx.Tx, progress episodeProgress) error {
		if progress.Publication.Revision != guess.Revision {
			return errRoleplayRevision
		}
		if guess.PredictionIndex >= len(progress.Publication.Editorial.Predictions) {
			return roleplay.ErrInvalidTurn
		}
		var locked bool
		if err := tx.QueryRow(ctx, q.EpisodeGuessLocked, scope.args()...).Scan(&locked); err != nil {
			return err
		}
		if locked || *progress.GuessesClosed {
			return errGuessClosed
		}
		_, err := tx.Exec(ctx, q.SaveEpisodeGuess, append(scope.args(), guess.Revision, guess.PredictionIndex, guess.Note)...)
		return err
	})
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"guess": guess})
}

func (s service) withWatchedProgress(ctx context.Context, scope roleplayScope, work func(pgx.Tx, episodeProgress) error) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.LockEpisodeProgress, scope.reader, scope.work); err != nil {
			return err
		}
		progress, err := scope.progress(ctx)
		if err != nil {
			return err
		}
		if !progress.Publication.Aired(scope.region, time.Now()) {
			return roleplay.ErrPublicationUnavailable
		}
		var watched bool
		if err := tx.QueryRow(ctx, q.CheckEpisodeWatched, scope.args()...).Scan(&watched); err != nil {
			return err
		}
		if !watched {
			return errRoleplayUnwatched
		}
		return work(tx, progress)
	})
}

func (s service) revealEpisode(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	ctx, scope := c.Request.Context(), characterScope(c)
	items := make([]episodeReveal, 0)
	err := s.withWatchedProgress(ctx, scope, func(tx pgx.Tx, progress episodeProgress) error {
		followups := scope.visibleFollowups(progress.Publication.ReaderEditorial().Followups)
		if len(followups) == 0 {
			return nil
		}
		chapters := followupChapters(followups)
		notes, err := knownGuessNotes(ctx, tx, scope, chapters)
		if err != nil {
			return err
		}
		if err := scope.rememberFollowups(ctx, tx, followups); err != nil {
			return err
		}
		for _, followup := range followups {
			ref := guessEvidenceKey{followup.Chapter, followup.Revision, followup.PredictionIndex}
			note, guessed := notes[ref]
			if !guessed {
				continue
			}
			items = append(items, episodeReveal{
				SourceChapter: followup.Chapter, SourceRevision: followup.Revision, PredictionIndex: followup.PredictionIndex,
				Title: followup.Prediction.Title, MyNote: note, Outcome: followup.Outcome, Reason: followup.Reason,
				Evidence: followup.Evidence,
			})
		}
		return nil
	})
	if err != nil {
		roleplayFailure(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

type guessEvidenceKey struct {
	chapter         string
	revision        int64
	predictionIndex int
}

func knownGuessNotes(ctx context.Context, tx pgx.Tx, scope roleplayScope, chapters []string) (map[guessEvidenceKey]string, error) {
	rows, err := tx.Query(ctx, q.ListEpisodeGuesses, scope.reader, scope.work, chapters)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := make(map[guessEvidenceKey]string)
	for rows.Next() {
		var ref guessEvidenceKey
		var note string
		if err := rows.Scan(&ref.chapter, &ref.revision, &ref.predictionIndex, &note); err != nil {
			return nil, err
		}
		notes[ref] = note
	}
	return notes, rows.Err()
}

func (p roleplayScope) visibleFollowups(followups []roleplay.Followup) []roleplay.Followup {
	visible := make([]roleplay.Followup, 0, len(followups))
	for _, item := range followups {
		if !roleplay.ValidSlug(item.Chapter) || !config.RoleplayEpisodeEnabled(p.work, item.Chapter) ||
			item.Revision < 1 || item.PredictionIndex < 0 || item.Prediction == nil ||
			(item.Outcome != "confirmed" && item.Outcome != "refuted" && item.Outcome != "open") {
			continue
		}
		visible = append(visible, item)
	}
	return visible
}

func followupChapters(followups []roleplay.Followup) []string {
	chapters := make([]string, 0, len(followups))
	for _, item := range followups {
		chapters = append(chapters, item.Chapter)
	}
	return chapters
}

func (p roleplayScope) rememberFollowups(ctx context.Context, tx pgx.Tx, followups []roleplay.Followup) error {
	if len(followups) == 0 {
		return nil
	}
	_, err := tx.Exec(ctx, q.LockRevealedEpisodeGuesses, p.reader, p.work, followupChapters(followups))
	return err
}
