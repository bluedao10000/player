package reader

import (
	"errors"
	"net/http"
	"regexp"
	"slices"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var companionAssetID = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (s service) companionArt(c *gin.Context) {
	id, variant := c.Param("asset"), c.Param("variant")
	if !companionAssetID.MatchString(id) || !slices.Contains([]string{"phone", "desktop", "thumbnail"}, variant) || c.Request.URL.RawQuery != "" {
		c.Status(http.StatusNotFound)
		return
	}
	var body []byte
	err := s.db.QueryRow(c.Request.Context(), q.CompanionMediaDelivery, id, variant).Scan(&body)
	if errors.Is(err, pgx.ErrNoRows) {
		c.Status(http.StatusNotFound)
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	c.Header("Cache-Control", "no-store, no-transform")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "image/webp", body)
}
