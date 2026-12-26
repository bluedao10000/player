package reader

import (
	"context"
	"log"
	"strings"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// No cross-pack identifier, user input or network address enters the funnel.
func packIdentity(c *gin.Context) (string, []byte) {
	values := c.Request.Header.Values("X-Pack-Visit")
	if len(values) != 1 {
		return "", nil
	}
	pack, key, ok := strings.Cut(values[0], "/")
	if !ok || !uuid4.MatchString(pack) || !uuid4.MatchString(key) {
		return "", nil
	}
	return pack, tokenDigest(pack + "/" + key)
}

func (s service) packVisit(c *gin.Context) {
	pack, visitor := packIdentity(c)
	if pack == "" {
		c.AbortWithStatus(400)
		return
	}
	if _, err := s.db.Exec(c.Request.Context(), q.PackVisit, pack, visitor); err != nil {
		unavailable(c)
		return
	}
	c.Status(204)
}

// A metrics error must not roll back an answer or login.
func recordPackEvent(ctx context.Context, tx pgx.Tx, query string, args ...any) {
	if err := pgx.BeginFunc(ctx, tx, func(sp pgx.Tx) error {
		_, err := sp.Exec(ctx, query, args...)
		return err
	}); err != nil {
		log.Print("pack attribution unavailable")
	}
}
