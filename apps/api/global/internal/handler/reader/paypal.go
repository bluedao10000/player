package reader

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"folio.local/apps/api/global/internal/service/payment"
)

const payPalWebhookPath = "/paypal/webhook"

func payPalError(c *gin.Context, status int, code string) {
	c.AbortWithStatusJSON(status, gin.H{"error": code, "code": code})
}

func payPalServiceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, payment.ErrInvalid):
		payPalError(c, 400, "invalid_request")
	case errors.Is(err, payment.ErrNotFound):
		payPalError(c, 404, "not_found")
	case errors.Is(err, payment.ErrConflict):
		payPalError(c, 409, "request_conflict")
	case errors.Is(err, payment.ErrPayPalNotApproved),
		errors.Is(err, payment.ErrPayPalRefunded), errors.Is(err, payment.ErrPayPalFinalized):
		payPalError(c, 409, err.Error())
	case errors.Is(err, payment.ErrPayPalDeclined), errors.Is(err, payment.ErrPayPalMismatch):
		payPalError(c, 422, err.Error())
	case errors.Is(err, payment.ErrPayPalSignature):
		payPalError(c, 403, "invalid_signature")
	default:
		payPalError(c, 503, "payment_unavailable")
	}
}

func readPayPalJSON(ctx context.Context, c *gin.Context, limit int64) ([]byte, bool) {
	request := c.Request
	media, _, err := mime.ParseMediaType(request.Header.Get("Content-Type"))
	encoding := request.Header.Values("Content-Encoding")
	if err != nil || media != "application/json" || len(request.Header.Values("Content-Type")) != 1 ||
		(len(encoding) != 0 && (len(encoding) != 1 || !strings.EqualFold(encoding[0], "identity"))) {
		payPalError(c, 415, "invalid_request")
		return nil, false
	}
	if request.ContentLength > limit {
		payPalError(c, 413, "invalid_request")
		return nil, false
	}
	if deadline, ok := ctx.Deadline(); ok {
		controller := http.NewResponseController(c.Writer)
		if controller.SetReadDeadline(deadline) == nil {
			defer controller.SetReadDeadline(time.Time{})
		}
	}
	raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, request.Body, limit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		payPalError(c, 413, "invalid_request")
		return nil, false
	}
	trimmed := bytes.TrimLeft(raw, " \t\r\n")
	if err != nil || len(trimmed) == 0 || trimmed[0] != '{' || !utf8.Valid(raw) || !json.Valid(raw) {
		payPalError(c, 400, "invalid_request")
		return nil, false
	}
	return raw, true
}

func readPayPalFields(ctx context.Context, c *gin.Context, allowed ...string) (map[string]string, bool) {
	raw, ok := readPayPalJSON(ctx, c, 8192)
	if !ok {
		return nil, false
	}
	fields := make(map[string]string, len(allowed))
	decoder := json.NewDecoder(bytes.NewReader(raw))
	// The bounded reader already validated a single JSON object.
	_, _ = decoder.Token()
	for decoder.More() {
		token, err := decoder.Token()
		key, isString := token.(string)
		_, exists := fields[key]
		var value *string
		if err != nil || !isString || exists || !containsPayPalField(allowed, key) ||
			decoder.Decode(&value) != nil || value == nil {
			payPalError(c, 400, "invalid_request")
			return nil, false
		}
		fields[key] = *value
	}
	if len(fields) != len(allowed) {
		payPalError(c, 400, "invalid_request")
		return nil, false
	}
	return fields, true
}

func containsPayPalField(fields []string, key string) bool {
	for _, field := range fields {
		if field == key {
			return true
		}
	}
	return false
}

func (s service) payPalCreate(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 18*time.Second)
	defer cancel()
	fields, ok := readPayPalFields(ctx, c, "plan", "locale", "request_id")
	if !ok {
		return
	}
	result, err := s.paypal.Create(ctx, c.GetString("reader"), fields["request_id"], fields["plan"], fields["locale"])
	if err != nil {
		payPalServiceError(c, err)
		return
	}
	c.JSON(200, result)
}

func (s service) payPalCapture(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 18*time.Second)
	defer cancel()
	if _, ok := readPayPalFields(ctx, c); !ok {
		return
	}
	order, err := s.paypal.Capture(ctx, c.GetString("reader"), c.Param("id"))
	if err != nil {
		payPalServiceError(c, err)
		return
	}
	status := http.StatusOK
	if order.Status == "pending" {
		status = http.StatusAccepted
	}
	c.JSON(status, gin.H{"order": order})
}

func (s service) payPalHistory(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 18*time.Second)
	defer cancel()
	orders, err := s.paypal.History(ctx, c.GetString("reader"))
	if err != nil {
		payPalServiceError(c, err)
		return
	}
	c.JSON(200, gin.H{"orders": orders})
}

func (s service) payPalWebhook(c *gin.Context) {
	if c.Request.URL.EscapedPath() != readerAPIPrefix()+payPalWebhookPath {
		c.Status(404)
		return
	}
	if c.Request.Method != http.MethodPost {
		c.Header("Allow", http.MethodPost)
		payPalError(c, 405, "invalid_request")
		return
	}
	if c.Request.URL.RawQuery != "" || c.Request.URL.ForceQuery {
		payPalError(c, 400, "invalid_request")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 18*time.Second)
	defer cancel()
	raw, ok := readPayPalJSON(ctx, c, payment.PayPalWebhookLimit)
	if !ok {
		return
	}
	if err := s.paypal.Webhook(ctx, c.Request.Header, raw); err != nil {
		payPalServiceError(c, err)
		return
	}
	c.Status(204)
}
