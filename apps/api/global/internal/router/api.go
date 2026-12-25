package router

import (
	"context"
	"crypto/subtle"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"go.uber.org/zap"

	"folio.local/apps/api/content"
	"folio.local/apps/api/global/internal/config"
	"folio.local/apps/api/global/internal/handler/billing"
	"folio.local/apps/api/global/internal/handler/knowledge"
	"folio.local/apps/api/global/internal/handler/reader"
)

func New(db *pgxpool.Pool, logger *zap.Logger, runtime ...*reader.ExplorationRuntime) *gin.Engine {
	agents, _ := config.LoadAPIAgents()
	return NewWithAgents(db, logger, agents, runtime...)
}

func NewWithAgents(db *pgxpool.Pool, logger *zap.Logger, agents config.AgentSettings, runtime ...*reader.ExplorationRuntime) *gin.Engine {
	return NewWithContent(db, logger, agents, nil, runtime...)
}
func NewWithContent(db *pgxpool.Pool, logger *zap.Logger, agents config.AgentSettings, publications *content.Reader, runtime ...*reader.ExplorationRuntime) *gin.Engine {
	engine := gin.New()
	if publications != nil {
		engine.Use(func(c *gin.Context) {
			c.Request = c.Request.WithContext(content.WithReader(c.Request.Context(), publications))
		})
	}
	engine.Use(func(c *gin.Context) {
		start := time.Now()
		c.Next()
		logger.Info("request", zap.String("method", c.Request.Method), zap.String("route", c.FullPath()), zap.Int("status", c.Writer.Status()), zap.Duration("duration", time.Since(start)))
	}, gin.Recovery())
	engine.GET("/healthz", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Second)
		defer cancel()
		if db.Ping(ctx) != nil {
			c.JSON(503, gin.H{"service": "api", "status": "unavailable"})
			return
		}
		c.JSON(200, gin.H{"service": "api", "status": "ok"})
	})
	RegisterWithAgents(engine, db, agents, runtime...)
	return engine
}

// Register installs public, authenticated reader, and operator routes.
func Register(r *gin.Engine, db *pgxpool.Pool, runtime ...*reader.ExplorationRuntime) {
	agents, _ := config.LoadAPIAgents()
	RegisterWithAgents(r, db, agents, runtime...)
}

func RegisterWithAgents(r *gin.Engine, db *pgxpool.Pool, agents config.AgentSettings, runtime ...*reader.ExplorationRuntime) {
	admin := adminGroup(r)
	billing.AdminRoutes(admin, db)
	reader.AdminRoutes(admin, db)
	reader.RoutesWithAgents(r, db, agents, runtime...)
	r.GET("/internal/health/exploration", reader.ExplorationHealthWithToken(db, agents.Bearer(), runtime...))
	knowledge.Routes(r, db)
}

func adminGroup(r *gin.Engine) *gin.RouterGroup {
	return r.Group("/api/v1/admin/knowledge", func(c *gin.Context) {
		operator := operatorFromBearer(c.GetHeader("Authorization"))
		if operator == "" {
			c.AbortWithStatus(401)
			return
		}
		c.Set("operator", operator)
		c.Header("Cache-Control", "no-store")
		c.Next()
	})
}

func operatorFromBearer(header string) string {
	token, operator := os.Getenv("KNOWLEDGE_ADMIN_TOKEN"), os.Getenv("KNOWLEDGE_ADMIN_OPERATOR")
	if operator == "" || len(token) < 32 || subtle.ConstantTimeCompare([]byte(header), []byte("Bearer "+token)) != 1 {
		return ""
	}
	return operator
}
