package reader

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// A replay of the same search in this turn reads its recorded snapshot.
func (s service) searchExplorationWeb(c *gin.Context, run, query string, lookup func(context.Context, string, string, string) ([]domain.Card, error)) {
	query = strings.Join(strings.Fields(query), " ")
	if query == "" || utf8.RuneCountInString(query) > 240 {
		fail(c, 400, "搜索词过长或为空")
		return
	}
	ctx := c.Request.Context()
	var title, edition, question string
	var allowSpoilers bool
	if err := s.db.QueryRow(ctx, q.Exploration["WebSearchScope"], run).Scan(&title, &edition, &question, &allowSpoilers); err != nil {
		scopeError(c, err)
		return
	}
	if !domain.PublicResearchQuestion(question) && !allowSpoilers {
		fail(c, 403, "这类剧情问题只按你当前的阅读进度来查")
		return
	}
	var call int64
	var started time.Time
	err := s.db.QueryRow(ctx, q.Exploration["BeginWebSearch"], run, query).Scan(&call, &started)
	if errors.Is(err, pgx.ErrNoRows) {
		var cards json.RawMessage
		var status string
		err = s.db.QueryRow(ctx, q.Exploration["WebSearchSnapshot"], run, query).Scan(&cards, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(c, 409, "这次搜索还没有拿到结果，请稍后再试")
			return
		}
		if err != nil {
			unavailable(c)
			return
		}
		if status == "searching" {
			c.Header("Retry-After", "2")
			c.Status(202)
			return
		}
		c.JSON(200, gin.H{"cards": cards, "searchStatus": status})
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	// A dropped Pi attachment may be retried. Finish the bounded lookup so its
	// replacement can read the same snapshot. EndWebSearch checks for a user stop.
	search, stop := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
	defer stop()
	cards, searchErr := lookup(search, title, edition, query)
	status := "completed"
	if searchErr != nil {
		status = "failed"
		cards = nil
	}
	if cards == nil {
		cards = []domain.Card{}
	}
	// The caller can disconnect while searching. Keep the progress entry accurate.
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
	defer cancel()
	raw, _ := json.Marshal(cards)
	tag, err := s.db.Exec(save, q.Exploration["EndWebSearch"], call, started, status, raw)
	if err != nil {
		unavailable(c)
		return
	}
	if tag.RowsAffected() == 0 {
		c.Status(409)
		return
	}
	c.JSON(200, gin.H{"cards": cards, "searchStatus": status})
}
