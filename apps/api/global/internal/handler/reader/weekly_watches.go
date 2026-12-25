package reader

import (
	"net/http"
	"strings"

	q "folio.local/apps/api/global/internal/repository/queries/reader"

	"folio.local/apps/agent/compat/global/roleplay"
	"github.com/gin-gonic/gin"
)

func (s service) weeklyWatches(c *gin.Context) {
	reader := c.GetString("reader")
	if expected := c.GetHeader("X-Reader-ID"); expected != "" && expected != reader {
		fail(c, http.StatusConflict, "你切换了登录账户，请刷新后再试。")
		return
	}
	input := c.QueryArray("episode")
	if len(input) == 0 || len(input) > 24 {
		fail(c, http.StatusBadRequest, "请选择要查看观看状态的分集。")
		return
	}
	for _, key := range input {
		work, chapter, ok := strings.Cut(key, "/")
		if !ok || !roleplay.ValidSlug(work) || !roleplay.ValidSlug(chapter) {
			fail(c, http.StatusBadRequest, "分集地址无效。")
			return
		}
	}
	var response struct {
		Watched []string `json:"watched"`
		Chatted []string `json:"chatted,omitempty"`
	}
	err := s.db.QueryRow(c.Request.Context(), q.WeeklyEpisodeWatches, reader, input).Scan(&response.Watched, &response.Chatted)
	if err != nil {
		unavailable(c)
		return
	}
	c.JSON(http.StatusOK, response)
}
