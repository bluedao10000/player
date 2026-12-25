package reader

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"

	"folio.local/apps/api/global/internal/service/payment"
)

func GlobalPaymentRoutes(r *gin.Engine, db *pgxpool.Pool, sandbox *payment.Sandbox) {
	if sandbox == nil || !GlobalMode() {
		return
	}
	s := service{db: db}
	g := r.Group("/api/v1/global-reader/test-payment-orders", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Header("X-Robots-Tag", "noindex")
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
	}, s.authenticate)
	reply := func(c *gin.Context, err error) {
		switch {
		case errors.Is(err, payment.ErrInvalid):
			fail(c, 400, "Invalid test payment request.")
		case errors.Is(err, payment.ErrNotFound):
			fail(c, 404, "Order or payer not found.")
		case errors.Is(err, payment.ErrConflict):
			fail(c, 409, "The request conflicts with an existing test payment.")
		default:
			fail(c, 503, "Test payments are temporarily unavailable.")
		}
	}
	g.POST("", func(c *gin.Context) {
		var in struct {
			Request string `json:"request_id"`
			Payer   string `json:"payer"`
		}
		if c.ShouldBindJSON(&in) != nil {
			reply(c, payment.ErrInvalid)
			return
		}
		order, err := sandbox.Create(c.Request.Context(), c.GetString("reader"), in.Request, in.Payer)
		if err != nil {
			reply(c, err)
			return
		}
		c.JSON(200, order)
	})
	g.GET("", func(c *gin.Context) {
		orders, err := sandbox.History(c.Request.Context(), c.GetString("reader"))
		if err != nil {
			reply(c, err)
			return
		}
		c.Data(200, "application/json", orders)
	})
	g.GET("/offer", func(c *gin.Context) {
		c.JSON(http.StatusOK, sandbox.Offer())
	})
	g.GET("/:id", func(c *gin.Context) {
		order, err := sandbox.Order(c.Request.Context(), c.GetString("reader"), c.Param("id"))
		if err != nil {
			reply(c, err)
			return
		}
		c.JSON(200, order)
	})
	g.POST("/:id/transactions", func(c *gin.Context) {
		var in struct {
			Hash string `json:"tx_hash"`
		}
		if c.ShouldBindJSON(&in) != nil {
			reply(c, payment.ErrInvalid)
			return
		}
		if err := sandbox.Submit(c.Request.Context(), c.GetString("reader"), c.Param("id"), in.Hash); err != nil {
			reply(c, err)
			return
		}
		c.Status(202)
	})
}
