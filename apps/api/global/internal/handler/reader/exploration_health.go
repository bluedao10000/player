package reader

import (
	"context"
	"crypto/subtle"
	"net/http"
	"os"
	"time"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

type explorationHealth struct {
	Slots              int    `json:"slots"`
	Active             int    `json:"active"`
	ExecutorConfigured bool   `json:"executorConfigured"`
	RunningGoTurns     int64  `json:"runningGoTurns"`
	ExpiredGoTurns     int64  `json:"expiredGoTurns"`
	RunningLegacyTurns int64  `json:"runningLegacyTurns"`
	Status             string `json:"status"`
}

func ExplorationHealth(db *pgxpool.Pool, runtime ...*ExplorationRuntime) gin.HandlerFunc {
	return ExplorationHealthWithToken(db, os.Getenv("FOLIO_EXPLORATION_TOKEN"), runtime...)
}

func ExplorationHealthWithToken(db *pgxpool.Pool, token string, runtime ...*ExplorationRuntime) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if len(token) < 32 || subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+token)) != 1 {
			c.Status(http.StatusForbidden)
			return
		}

		health := explorationHealth{Slots: ExplorationSlots(), Status: "ok"}
		if len(runtime) > 0 && runtime[0] != nil {
			r := runtime[0]
			health.Slots = r.slots
			_, unavailable := r.executor.(unavailableTurnExecutor)
			health.ExecutorConfigured = !unavailable
			r.mu.Lock()
			health.Active = len(r.active)
			r.mu.Unlock()
		}
		if db == nil {
			health.Status = "degraded"
			c.JSON(http.StatusServiceUnavailable, health)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		err := db.QueryRow(ctx, q.ExplorationHealth).Scan(&health.RunningGoTurns, &health.ExpiredGoTurns, &health.RunningLegacyTurns)
		status := http.StatusOK
		if err != nil || !health.ExecutorConfigured {
			health.Status = "degraded"
			status = http.StatusServiceUnavailable
		}
		c.JSON(status, health)
	}
}
