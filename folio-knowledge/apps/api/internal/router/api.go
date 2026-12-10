package router

import (
	"anime-agent/api/internal/handler/workbench"
	"crypto/subtle"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
)

func Register(r *gin.Engine, db *pgxpool.Pool) {
	workbench.Routes(r, db, operatorFromBearer)
	if path := os.Getenv("WORKBENCH_CONTRACT_PATH"); path != "" {
		r.Match([]string{"GET", "HEAD"}, "/docs/api-contract.md", func(c *gin.Context) {
			c.Header("Content-Type", "text/plain; charset=utf-8")
			c.Header("X-Content-Type-Options", "nosniff")
			c.File(path)
		})
	}
}
func operatorFromBearer(header string) string {
	token, operator := os.Getenv("KNOWLEDGE_ADMIN_TOKEN"), os.Getenv("KNOWLEDGE_ADMIN_OPERATOR")
	if operator == "" || len(token) < 32 || subtle.ConstantTimeCompare([]byte(header), []byte("Bearer "+token)) != 1 {
		return ""
	}
	return operator
}
