package reader

import (
	"errors"
	"net/http"
	"os"
	"regexp"
	"slices"
	"time"

	q "anime-agent/api/internal/repository/queries/reader"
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

func (s service) companionExposure(c *gin.Context) {
	var input struct {
		AssetID string    `json:"asset_id"`
		TurnID  string    `json:"turn_id"`
		Consent time.Time `json:"consent_since"`
	}
	env := os.Getenv("FOLIO_ANALYTICS_ENV")
	if !slices.Contains([]string{"production", "development", "test"}, env) ||
		c.GetHeader("Sec-Purpose") != "" || c.GetHeader("Purpose") != "" ||
		traffic(visitEvent{}, c.Request.UserAgent()) != "reader" {
		c.Status(http.StatusNoContent)
		return
	}
	if c.ShouldBindJSON(&input) != nil || !companionAssetID.MatchString(input.AssetID) ||
		!uuid4.MatchString(input.TurnID) || input.Consent.IsZero() || input.Consent.After(time.Now().Add(time.Minute)) {
		c.Status(http.StatusBadRequest)
		return
	}
	if _, err := s.db.Exec(c.Request.Context(), q.RecordCompanionExposure, c.GetString("reader"), input.TurnID, input.AssetID, env); err != nil {
		unavailable(c)
		return
	}
	c.Status(http.StatusNoContent)
}
