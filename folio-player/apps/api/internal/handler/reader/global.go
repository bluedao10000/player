package reader

import (
	"errors"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	billing "anime-agent/api/internal/repository/queries/billing"
	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/payment"
	account "anime-agent/api/internal/service/reader"
)

const globalContextHeader = "X-Reader-Site-Context"

func (s service) globalContext(c *gin.Context) {
	if c.GetHeader(globalContextHeader) != "global-v1" {
		return
	}
	switch c.FullPath() {
	case "/api/v1/reader/wechat/start", "/api/v1/reader/wechat/link",
		"/api/v1/reader/wechat/finish", "/api/v1/reader/membership/checkout":
		c.AbortWithStatus(404)
		return
	}
	switch c.FullPath() {
	case "/api/v1/reader/methods", "/api/v1/reader/membership", "/api/v1/reader/state":
		c.Header("X-Global-Reader-Version", "1")
	}
	ctx := account.WithGlobal(c.Request.Context(), s.sepoliaSandbox)
	if !strings.HasPrefix(c.FullPath(), "/api/v1/reader/paypal/") {
		sandbox, err := s.paypal.Sandbox(ctx)
		if err != nil {
			unavailable(c)
			return
		}
		ctx = account.WithPayPalSandbox(ctx, sandbox)
	}
	c.Request = c.Request.WithContext(ctx)
}

func globalOnly(c *gin.Context) {
	if !account.Global(c.Request.Context()) {
		c.AbortWithStatus(404)
	}
}

func (s service) activeSession(c *gin.Context) (bool, error) {
	token, ok := bearer(c)
	if !ok {
		return false, nil
	}
	var id string
	err := s.db.QueryRow(c.Request.Context(), q.AuthenticateSession, tokenDigest(token)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s service) requireGuest(c *gin.Context) {
	active, err := s.activeSession(c)
	if err != nil {
		unavailable(c)
	} else if active {
		fail(c, 409, "active_session")
	}
}

func (s service) globalAuth(g *gin.RouterGroup) {
	global := g.Group("", globalOnly)
	global.Any("/paypal/webhook", s.payPalWebhook)
	if s.google != nil {
		global.POST("/google/start", s.requireGuest, s.googleStart)
		global.POST("/google/finish", s.googleFinish)
		global.POST("/google/confirm-email", s.requireGuest, s.googleConfirmEmail)
	}
	if s.wallet.origin != nil {
		global.POST("/wallet/challenge", s.requireGuest, s.issueWallet(s.wallet))
		global.POST("/wallet/verify", s.requireGuest, s.verifyWallet(s.wallet))
	}
}

func (s service) globalAccount(g *gin.RouterGroup) {
	g.POST("/paypal/orders", s.payPalCreate)
	g.GET("/paypal/orders", s.payPalHistory)
	g.POST("/paypal/orders/:id/capture", s.payPalCapture)
	if s.wallet.origin != nil {
		g.POST("/wallet/link/challenge", s.issueWallet(s.wallet))
		g.POST("/wallet/link/verify", s.verifyWallet(s.wallet))
	}
	g.POST("/wallet/unlink", s.unlinkWallet)
	g.POST("/payment-orders", s.createWeb3Order)
	g.GET("/payment-orders", s.web3History)
	g.GET("/payment-orders/:id", s.web3Order)
	g.POST("/payment-orders/:id/transactions", s.submitWeb3Transaction)
}

func (s service) methods(c *gin.Context) {
	if account.Global(c.Request.Context()) {
		c.JSON(200, gin.H{"wechat": false, "google": s.google != nil, "wallet": s.wallet.origin != nil})
		return
	}
	c.JSON(200, gin.H{"wechat": wechatEnabled()})
}

func (s service) globalMembership(c *gin.Context) {
	ctx := c.Request.Context()
	var summary gin.H
	if err := account.WithGlobalView(ctx, s.db, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, billing.GlobalPlanSummary, c.GetString("reader"), account.GlobalChain(ctx)).Scan(&summary)
	}); err != nil {
		unavailable(c)
		return
	}
	offers, err := s.payments.Offers(ctx)
	if err != nil {
		unavailable(c)
		return
	}
	if s.wallet.origin != nil {
		summary["walletChainId"] = s.wallet.chain
	}
	summary["paymentAvailable"] = len(offers) > 0
	summary["offers"] = offers
	paypalOffers, err := s.paypal.Offers(ctx)
	if err != nil {
		unavailable(c)
		return
	}
	summary["paypalAvailable"] = len(paypalOffers) != 0
	summary["paypalOffers"] = paypalOffers
	c.JSON(200, summary)
}

func web3Error(c *gin.Context, err error) {
	switch {
	case errors.Is(err, payment.ErrInvalid):
		fail(c, 400, "invalid_request")
	case errors.Is(err, payment.ErrNotFound):
		fail(c, 404, "not_found")
	case errors.Is(err, payment.ErrConflict):
		fail(c, 409, "conflict")
	default:
		fail(c, 503, "payment_unavailable")
	}
}

func (s service) createWeb3Order(c *gin.Context) {
	var in struct {
		RequestID string `json:"request_id"`
		Payer     string
		Plan      string
	}
	if c.ShouldBindJSON(&in) != nil {
		web3Error(c, payment.ErrInvalid)
		return
	}
	order, err := s.payments.Create(c.Request.Context(), c.GetString("reader"), in.RequestID, in.Plan, in.Payer)
	if err != nil {
		web3Error(c, err)
		return
	}
	c.JSON(200, order)
}

func (s service) web3History(c *gin.Context) {
	orders, err := s.payments.History(c.Request.Context(), c.GetString("reader"))
	if err != nil {
		web3Error(c, err)
		return
	}
	c.Data(200, "application/json", orders)
}

func (s service) web3Order(c *gin.Context) {
	order, err := s.payments.Order(c.Request.Context(), c.GetString("reader"), c.Param("id"))
	if err != nil {
		web3Error(c, err)
		return
	}
	c.JSON(200, order)
}

func (s service) submitWeb3Transaction(c *gin.Context) {
	var in struct {
		Hash string `json:"tx_hash"`
	}
	if c.ShouldBindJSON(&in) != nil {
		web3Error(c, payment.ErrInvalid)
		return
	}
	if err := s.payments.Submit(c.Request.Context(), c.GetString("reader"), c.Param("id"), in.Hash); err != nil {
		web3Error(c, err)
		return
	}
	c.Status(202)
}
