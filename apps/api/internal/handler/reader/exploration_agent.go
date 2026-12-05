package reader

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type previousAnswer struct {
	Question string          `json:"question"`
	Answer   string          `json:"answer"`
	Artifact json.RawMessage `json:"artifact,omitempty"`
}
type exploreJob struct {
	Run           string           `json:"turnId"`
	Work          string           `json:"work"`
	WorkTitle     string           `json:"workTitle,omitempty"`
	Edition       string           `json:"edition,omitempty"`
	CastNames     []string         `json:"castNames,omitempty"`
	Chapter       string           `json:"chapter"`
	Scene         string           `json:"scene"`
	Question      string           `json:"question"`
	AllowSpoilers bool             `json:"allowSpoilers,omitempty"`
	History       []previousAnswer `json:"history"`
	ToolToken     string           `json:"toolToken"`
	version       int64
	anchor        string
	attempt       int
}

// Only Gin resolves the scope. The callback credential can read one running turn.
func toolCredential(run, secret string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("folio-exploration-tool/" + run))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s service) explorationTool(c *gin.Context) {
	var in struct {
		TurnID, Tool, Query, Perspective string
		StoryAt                          *int
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8192)
	secret := os.Getenv("FOLIO_EXPLORATION_TOKEN")
	if c.ShouldBindJSON(&in) != nil || !uuid4.MatchString(in.TurnID) || utf8.RuneCountInString(in.Query) > 1200 || len(in.Perspective) > 150 {
		c.Status(400)
		return
	}
	if len(secret) < 32 || !hmac.Equal([]byte(c.GetHeader("Authorization")), []byte("Bearer "+toolCredential(in.TurnID, secret))) {
		c.Status(403)
		return
	}
	if in.Tool == "report_progress" {
		switch in.Query {
		case "understand", "gather", "compose", "check":
			var active bool
			if err := s.db.QueryRow(c.Request.Context(), q.Exploration["RecordProgress"], in.TurnID, in.Query).Scan(&active); err != nil {
				unavailable(c)
				return
			}
			if !active {
				c.Status(http.StatusNotFound)
				return
			}
			c.Status(http.StatusNoContent)
		default:
			c.Status(http.StatusBadRequest)
		}
		return
	}
	if in.Tool == "search_web" {
		s.searchExplorationWeb(c, in.TurnID, in.Query, domain.SearchWeb)
		return
	}
	ctx := c.Request.Context()
	var job ExplorationJob
	scope := domain.StoryScope{Perspective: in.Perspective, StoryAt: in.StoryAt}
	err := s.db.QueryRow(ctx, q.Exploration["Scope"], in.TurnID).Scan(
		&job.Work, &job.EffectiveChapter, &job.EffectiveScene, &job.Version, &job.ReadingAnchor, &scope.Question,
		&scope.Snapshot, &job.AllowSpoilers, &job.Chapter, &job.Scene, &job.Members,
	)
	if err != nil {
		scopeError(c, err)
		return
	}
	scope.AllowSpoilers = job.AllowSpoilers
	if job.Members != nil {
		scope.ValidateSnapshot = func(ctx context.Context, tx pgx.Tx) error {
			return job.validateScope(ctx, tx)
		}
	}
	cards, err := domain.LookupStoryAt(ctx, s.db, job.Work, job.EffectiveChapter, job.EffectiveScene, in.Tool, in.Query,
		job.Version, job.ReadingAnchor, scope)
	if errors.Is(err, domain.ErrUnknownTool) {
		c.Status(400)
		return
	}
	if err != nil {
		scopeError(c, err)
		return
	}
	if cards == nil {
		cards = []domain.Card{}
	}
	raw, err := json.Marshal(cards)
	if err != nil {
		unavailable(c)
		return
	}
	perspective := in.Perspective
	if perspective == "" {
		var selected []string
		for _, card := range cards {
			if card.Perspective != "" && !slices.Contains(selected, card.Perspective) {
				selected = append(selected, card.Perspective)
			}
		}
		perspective = strings.Join(selected, ",")
	}
	tag, err := s.db.Exec(ctx, q.Exploration["RecordScoped"], in.TurnID, in.Tool, in.Query, raw, perspective, in.StoryAt)
	if err != nil {
		unavailable(c)
		return
	}
	if tag.RowsAffected() == 0 {
		c.Status(409)
		return
	}
	c.JSON(200, gin.H{"cards": cards})
}

func (s service) dispatchTurn(ctx context.Context, reader, work, sessionID string) error {
	job := exploreJob{Work: work}
	err := s.db.QueryRow(ctx, q.Exploration["Claim"], reader, work, sessionID).Scan(&job.Run, &job.Question, &job.Chapter, &job.Scene, &job.version, &job.anchor, &job.attempt, &job.WorkTitle, &job.Edition, &job.AllowSpoilers)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	go s.executeExploration(job)
	return nil
}

// ResumeExplorations also finalizes accepted questions when the reader has closed the app.
func ResumeExplorations(ctx context.Context, db *pgxpool.Pool) {
	if len(os.Getenv("FOLIO_EXPLORATION_TOKEN")) < 32 {
		return
	}
	s := service{db: db}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		if err := s.recoverExplorations(ctx); err != nil && ctx.Err() == nil {
			log.Printf("exploration recovery scan: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s service) recoverExplorations(ctx context.Context) error {
	rows, err := s.db.Query(ctx, q.Exploration["RecoverableSessions"])
	if err != nil {
		return err
	}
	type location struct{ Reader, Work, Session string }
	sessions, err := pgx.CollectRows(rows, pgx.RowToStructByPos[location])
	if err != nil {
		return err
	}
	for _, v := range sessions {
		if err := s.dispatchTurn(ctx, v.Reader, v.Work, v.Session); err != nil {
			return err
		}
	}
	return nil
}

var explorationClient = &http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}

func callExploreAgent(ctx context.Context, path string, body any) (*http.Response, error) {
	secret := os.Getenv("FOLIO_EXPLORATION_TOKEN")
	if len(secret) < 32 {
		return nil, errors.New("exploration token is not configured")
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("FOLIO_LEGACY_EXPLORATION_URL")), "/")
	if base == "" {
		base = strings.TrimRight(os.Getenv("KNOWLEDGE_RESEARCH_URL"), "/")
	}
	if base == "" {
		base = "http://127.0.0.1:4312"
	}
	req, err := http.NewRequestWithContext(ctx, "POST", base+"/internal/exploration"+path, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Content-Type", "application/json")
	return explorationClient.Do(req)
}
func interruptAgent(run string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	resp, err := callExploreAgent(ctx, "/interrupt", gin.H{"turnId": run})
	if err == nil {
		resp.Body.Close()
	}
}

func (s service) executeExploration(job exploreJob) {
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()
	reply, retry, err := s.runExploration(ctx, job)
	writeCtx, done := context.WithTimeout(context.Background(), 5*time.Second)
	defer done()
	if retry && job.attempt < 4 {
		if _, writeErr := s.db.Exec(writeCtx, q.Exploration["Reattach"], job.Run, job.attempt); writeErr != nil {
			log.Printf("exploration %s could not release lease: %v", job.Run, writeErr)
		}
		return
	}
	status := "completed"
	if err != nil || retry {
		status = "failed"
		reply = explorationReply{Cards: []domain.Card{}}
	}
	raw, _ := json.Marshal(reply.Cards)
	artifact, _ := json.Marshal(reply.Artifact)
	if reply.Artifact == nil {
		artifact = nil
	}
	tag, writeErr := s.db.Exec(writeCtx, q.Exploration["Finish"], job.Run, job.attempt, status, reply.Answer, raw, artifact, reply.AnswerStatus)
	if writeErr != nil {
		log.Printf("exploration %s could not finalize: %v", job.Run, writeErr)
		return
	}
	if tag.RowsAffected() == 1 && status == "failed" {
		log.Printf("exploration %s failed on attempt %d: %v", job.Run, job.attempt, err)
		if retry {
			interruptAgent(job.Run)
		}
	}
}

func (s service) runExploration(ctx context.Context, job exploreJob) (explorationReply, bool, error) {
	rows, err := s.db.Query(ctx, q.Exploration["History"], job.Run)
	if err != nil {
		return explorationReply{}, true, err
	}
	job.History, err = pgx.CollectRows(rows, pgx.RowToStructByPos[previousAnswer])
	if err != nil {
		return explorationReply{}, true, err
	}
	if job.History == nil {
		job.History = []previousAnswer{}
	}
	// Pi applies this exact cast check before asking for its final review. The
	// roster is server metadata and is never part of the reader's reply.
	gap := questionStoryGap(job.Question)
	if gap != "" {
		job.CastNames, err = s.editionCastNames(ctx, job.version)
		if err != nil {
			return explorationReply{}, true, err
		}
	}
	job.ToolToken = toolCredential(job.Run, os.Getenv("FOLIO_EXPLORATION_TOKEN"))
	resp, err := callExploreAgent(ctx, "", job)
	if err != nil {
		return explorationReply{}, true, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		detailBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		detail := strings.TrimSpace(string(detailBytes))
		msg := fmt.Sprintf("agent HTTP %d", resp.StatusCode)
		if detail != "" {
			msg = fmt.Sprintf("agent HTTP %d: %s", resp.StatusCode, detail)
		}
		return explorationReply{}, resp.StatusCode == 202 || resp.StatusCode == 502 || resp.StatusCode == 503 || resp.StatusCode == 504, errors.New(msg)
	}
	var out struct {
		FinalReviewed bool   `json:"finalReviewed"`
		AnswerStatus  string `json:"answerStatus"`
		GapCode       string
		Answer        string
		CardIDs       []string
		Artifact      *exploreArtifact
	}
	const maxReplyBytes = 192 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxReplyBytes+1))
	if err != nil || len(body) > maxReplyBytes || json.Unmarshal(body, &out) != nil || strings.TrimSpace(out.Answer) == "" || utf8.RuneCountInString(out.Answer) > 6000 || len(out.CardIDs) > 16 {
		return explorationReply{}, false, errors.New("invalid exploration answer")
	}
	switch out.AnswerStatus {
	case "":
	case "full", "limited":
		if !out.FinalReviewed || len(out.CardIDs) == 0 {
			return explorationReply{}, false, errors.New("unreviewed or uncited story answer")
		}
	case "gap":
		if len(out.CardIDs) != 0 || out.FinalReviewed || out.Artifact != nil {
			return explorationReply{}, false, errors.New("invalid story gap")
		}
	default:
		return explorationReply{}, false, errors.New("invalid story answer status")
	}
	rows, err = s.db.Query(ctx, q.Exploration["Evidence"], job.Run)
	if err != nil {
		return explorationReply{}, true, err
	}
	defer rows.Close()
	byID := map[string]domain.Card{}
	var searched, searchFailed, hadWebResults bool
	for rows.Next() {
		var found []domain.Card
		var tool, state string
		if err := rows.Scan(&found, &tool, &state); err != nil {
			return explorationReply{}, false, err
		}
		if tool == "search_web" {
			searched = searched || state == "completed"
			hadWebResults = hadWebResults || len(found) > 0
			searchFailed = searchFailed || state == "failed"
		}
		for _, card := range found {
			byID[card.ID] = card
		}
	}
	if err := rows.Err(); err != nil {
		return explorationReply{}, true, err
	}
	cards := []domain.Card{}
	for _, id := range out.CardIDs {
		card, ok := byID[id]
		if !ok {
			return explorationReply{}, false, errors.New("unknown card")
		}
		cards = append(cards, card)
		delete(byID, id)
	}
	if out.FinalReviewed {
		if gap == "" {
			return explorationReply{}, false, errors.New("unexpected final story reply")
		}
		reply, err := finalStoryReply(job.CastNames, gap, out.Answer, out.Artifact, cards)
		reply.AnswerStatus = out.AnswerStatus
		if err == nil && len(reply.Cards) == 0 {
			if reply.AnswerStatus != "" {
				reply.AnswerStatus = "gap"
				reply.Answer = writingFailureAnswer(job.Question)
			}
			log.Printf("exploration %s rejected final story cast", job.Run)
		}
		return reply, false, err
	}
	if out.Artifact == nil {
		out.Artifact = sourceAnswerCard(job.Question, cards)
	}
	if !out.Artifact.valid(cards) {
		return explorationReply{}, false, errors.New("invalid exploration artifact or citation")
	}
	out.Answer, err = s.checkStoryCast(ctx, job.version, job.Question, out.Answer, out.Artifact, cards)
	if err != nil {
		return explorationReply{}, true, err
	}
	if len(cards) == 0 {
		verifiedGap := domain.StoryGap(job.Question, out.GapCode)
		switch {
		case out.AnswerStatus == "gap" && out.GapCode == "writing_failed" && gap != "":
			out.Answer = writingFailureAnswer(job.Question)
		case verifiedGap != "":
			out.Answer = verifiedGap
		case searchFailed && !searched:
			out.Answer = "这一处剧情里还没细说，网上现在也查不到，稍后再试试吧。"
		case searched && !hadWebResults:
			out.Answer = "剧情里和网上都没查到能印证这一点的说法。"
		case searched:
			out.Answer = "查到了一些相关网页，但还是没法确认你问的这一处。"
		default:
			out.Answer = "这一处剧情里还没细说，暂时没法确认。"
		}
	}
	return explorationReply{AnswerStatus: out.AnswerStatus, Answer: out.Answer, Cards: cards, Artifact: out.Artifact}, false, nil
}

func writingFailureAnswer(question string) string {
	if strings.ContainsFunc(question, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
		return "刚才这段没整理好，再试一次看看。"
	}
	return "I found the relevant passages, but could not put together a clean answer this time. Please try again."
}
