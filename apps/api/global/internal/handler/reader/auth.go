package reader

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/mail"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	"folio.local/apps/api/global/internal/config"
	queries "folio.local/apps/api/global/internal/repository/queries/reader"
	"folio.local/apps/api/global/internal/service/membership"
	"folio.local/apps/api/global/internal/service/payment"
	mailer "folio.local/apps/api/global/internal/service/reader"
)

type service struct {
	agents         config.AgentSettings
	db             *pgxpool.Pool
	runtime        *ExplorationRuntime
	google         googleProvider
	wallet         walletConfig
	sepoliaSandbox bool
	payments       *payment.Engine
	paypal         *payment.PayPal
	mailReady      func() bool
	sendCode       func(context.Context, string, string) error
}

// GlobalMode isolates the public Global reader API from domestic authentication and payment providers.
func GlobalMode() bool { return os.Getenv("FOLIO_MARKET") == "global" }

func Routes(r *gin.Engine, db *pgxpool.Pool, runtime ...*ExplorationRuntime) {
	agents, _ := config.LoadAPIAgents()
	RoutesWithAgents(r, db, agents, runtime...)
}

func RoutesWithAgents(r *gin.Engine, db *pgxpool.Pool, agents config.AgentSettings, runtime ...*ExplorationRuntime) {
	s := service{db: db, agents: agents, payments: payment.New(db), paypal: payment.NewPayPal(db, nil), mailReady: mailer.MailConfigured, sendCode: mailer.SendLoginCode}
	if google := mailer.GoogleConfiguration(); google != nil {
		s.google = google
	}
	s.wallet, _ = walletConfiguration()
	s.sepoliaSandbox = os.Getenv("WEB3_MEMBERSHIP_MODE") == "sepolia-sandbox" && s.wallet.chain == mailer.BaseSepolia
	s.routes(r, runtime...)
}

func readerAPIPrefix() string {
	if GlobalMode() {
		return "/api/v1/global-reader"
	}
	return "/api/v1/reader"
}

func (s service) routes(r *gin.Engine, runtime ...*ExplorationRuntime) {
	if len(runtime) > 0 {
		s.runtime = runtime[0]
	}
	prefix := readerAPIPrefix()
	global := GlobalMode()
	g := r.Group(prefix, func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Header("X-Robots-Tag", "noindex")
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
	}, s.globalContext)
	g.GET("/roleplay/:work/:chapter/status", s.roleplayStatus)
	g.POST("/code", s.issue)
	g.POST("/verify", s.verify)
	g.GET("/methods", s.methods)
	s.globalAuth(g)
	s.globalAccount(g.Group("", globalOnly, s.authenticate))
	if global {
		g.Use(s.authenticate)
		s.episodeProgressRoutes(g)
		s.roleplayRoutes(g)
		if os.Getenv("FOLIO_GLOBAL_EXPLORATION") == "true" {
			s.explorationRoutes(g)
		}
		g.GET("/state", s.state)
		g.GET("/weekly-watches", s.weeklyWatches)
		g.GET("/membership", s.membership)
		g.POST("/merge", s.merge)
		g.POST("/bookmark", s.bookmark)
		g.POST("/progress", s.progress)
		g.POST("/email/link", s.verify)
		g.GET("/session", func(c *gin.Context) {
			id := c.GetString("reader")
			summary, err := membership.TestSummary(c.Request.Context(), s.db, id)
			if err != nil {
				unavailable(c)
				return
			}
			var hasEmail bool
			var wallets []string
			if err := s.db.QueryRow(c.Request.Context(), queries.GlobalReaderIdentities, id).Scan(&hasEmail, &wallets); err != nil {
				unavailable(c)
				return
			}
			c.JSON(http.StatusOK, gin.H{"id": id, "membership": summary, "has_email": hasEmail, "wallets": wallets})
		})
		g.POST("/logout", s.logout)
		return
	}
	g.POST("/analytics", s.analytics)
	g.Use(s.authenticate)
	s.episodeProgressRoutes(g)
	s.explorationRoutes(g)
	s.roleplayRoutes(g)
	g.GET("/membership", s.membership)
	g.POST("/email/link", s.verify)
	g.GET("/state", s.state)
	g.GET("/weekly-watches", s.weeklyWatches)
	g.POST("/logout", s.logout)
	g.POST("/merge", s.merge)
	g.POST("/bookmark", s.bookmark)
	g.POST("/progress", s.progress)
}

func fail(c *gin.Context, status int, msg string) { c.AbortWithStatusJSON(status, gin.H{"error": msg}) }
func unavailable(c *gin.Context)                  { fail(c, 503, "读者服务暂时不可用，请稍后重试。") }
func identity(c *gin.Context) (string, string, bool) {
	var in struct {
		Email string
		Code  string
	}
	if c.ShouldBindJSON(&in) != nil {
		fail(c, 400, "请输入邮箱。")
		return "", "", false
	}
	email, ok := normalizedEmail(c, in.Email)
	return email, in.Code, ok
}

func normalizedEmail(c *gin.Context, address string) (string, bool) {
	email, ok := parseEmail(address)
	if !ok {
		fail(c, 400, "邮箱格式不正确。")
		return "", false
	}
	return email, true
}

var errCodeLimited = errors.New("cooldown")
var errLinked = errors.New("identity already linked")

func generateCode() (string, []byte, error) {
	number, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", nil, err
	}
	code := fmt.Sprintf("%06d", number.Int64())
	hash, err := bcrypt.GenerateFromPassword([]byte(code), bcrypt.DefaultCost)
	return code, hash, err
}

func reserveCode(ctx context.Context, tx pgx.Tx, email string, hash []byte) error {
	// Serialize reservations so cooldowns and the shared mail budget hold across replicas.
	if _, err := tx.Exec(ctx, queries.LockCodeIssuer); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, queries.PurgeOldCodes); err != nil {
		return err
	}
	var busy bool
	if err := tx.QueryRow(ctx, queries.CodeQuotaReached).Scan(&busy); err != nil {
		return err
	}
	if busy {
		return errCodeLimited
	}
	tag, err := tx.Exec(ctx, queries.IssueCode, email, hash)
	if err == nil && tag.RowsAffected() == 0 {
		return errCodeLimited
	}
	return err
}

func parseEmail(address string) (string, bool) {
	email := strings.ToLower(strings.TrimSpace(address))
	addr, err := mail.ParseAddress(email)
	return email, err == nil && addr.Address == email && len(email) <= 254 && !strings.ContainsAny(email, "\r\n")
}

func (s service) issue(c *gin.Context) {
	email, _, ok := identity(c)
	if !ok {
		return
	}
	if !mailer.MailConfigured() {
		fail(c, 503, "邮箱登录暂时不可用，请稍后再试。")
		return
	}
	ctx := c.Request.Context()
	code, hash, err := generateCode()
	if err != nil {
		unavailable(c)
		return
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error { return reserveCode(ctx, tx, email, hash) })
	if errors.Is(err, errCodeLimited) {
		c.Header("Retry-After", "60")
		fail(c, 429, "请稍后再获取验证码。")
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	if err = mailer.SendLoginCode(ctx, email, code); err != nil {
		_, _ = s.db.Exec(context.WithoutCancel(ctx), queries.InvalidateUndeliveredCode, email, hash)
		fail(c, 503, "邮件暂时无法送达，请稍后重试。")
		return
	}
	c.Status(204)
}

func (s service) verify(c *gin.Context) {
	email, code, ok := identity(c)
	if !ok {
		return
	}
	invalid := func() { fail(c, 400, "验证码无效或已过期，请检查或重新获取。") }
	if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
		invalid()
		return
	}
	ctx := c.Request.Context()
	var token string
	verified := false
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var hash []byte
		err := tx.QueryRow(ctx, queries.AttemptCode, email).Scan(&hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if bcrypt.CompareHashAndPassword(hash, []byte(code)) != nil {
			return nil
		}
		if _, err = tx.Exec(ctx, queries.ConsumeCode, email); err != nil {
			return err
		}
		var id string
		if owner := c.GetString("reader"); owner != "" {
			tag, err := tx.Exec(ctx, queries.BindEmail, owner, email)
			var conflict *pgconn.PgError
			if errors.As(err, &conflict) && conflict.Code == "23505" {
				return errLinked
			}
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return errLinked
			}
			verified = true
			return nil
		}
		if err = tx.QueryRow(ctx, queries.FindOrCreateReader, email).Scan(&id); err != nil {
			return err
		}
		token, err = newSession(ctx, tx, id)
		verified = err == nil
		return err
	})
	if errors.Is(err, errLinked) {
		fail(c, 409, "这个邮箱已经绑过其他账户，或者当前账户已经绑过邮箱了。")
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	if !verified {
		invalid()
		return
	}
	if token == "" {
		c.Status(204)
		return
	}
	c.JSON(200, gin.H{"token": token})
}

func randomToken() (string, error) {
	raw := make([]byte, 32)
	_, err := rand.Read(raw)
	return hex.EncodeToString(raw), err
}

func tokenDigest(token string) []byte {
	digest := sha256.Sum256([]byte(token))
	return digest[:]
}

func newSession(ctx context.Context, tx pgx.Tx, id string) (string, error) {
	token, err := randomToken()
	if err != nil {
		return "", err
	}
	digest := tokenDigest(token)
	if _, err = tx.Exec(ctx, queries.PurgeSessions); err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, queries.CreateSession, digest, id)
	return token, err
}

func bearer(c *gin.Context) (string, bool) {
	token, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
	return token, ok && len(token) == 64
}

func (s service) authenticate(c *gin.Context) {
	token, ok := bearer(c)
	if !ok {
		fail(c, 401, "请先登录。")
		return
	}
	digest := sha256.Sum256([]byte(token))
	var id string
	err := s.db.QueryRow(c.Request.Context(), queries.AuthenticateSession, digest[:]).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 401, "登录状态已过期，请重新登录。")
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	c.Set("reader", id)
	c.Set("digest", digest[:])
	if c.Request.Method == "POST" && c.GetHeader("X-Reader-ID") != id {
		fail(c, 409, "你切换了登录账户，请刷新后再试。")
	}
}

func (s service) logout(c *gin.Context) {
	if _, err := s.db.Exec(c.Request.Context(), queries.RevokeSession, c.MustGet("digest")); err != nil {
		unavailable(c)
		return
	}
	c.Status(204)
}
