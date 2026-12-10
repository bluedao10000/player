package reader

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/payment"
	account "anime-agent/api/internal/service/reader"
	"anime-agent/api/internal/service/readerquota"
	fixture "anime-agent/api/internal/testsupport/fixtures"
)

type payPalFakeOrder struct {
	id, local, value, currency string
	status, capture, custom    string
	captures                   int
	final                      bool
}

func (o *payPalFakeOrder) representation() gin.H {
	unit := gin.H{"custom_id": o.local, "amount": gin.H{"currency_code": "USD", "value": o.value}}
	if o.captures > 0 {
		captures := []gin.H{}
		for i := 0; i < o.captures; i++ {
			capture := gin.H{"id": o.id + "CAP", "status": o.capture, "final_capture": o.final,
				"amount":      gin.H{"currency_code": o.currency, "value": o.value},
				"create_time": "2025-01-01T12:00:00Z"}
			switch o.custom {
			case "":
			case "null":
				capture["custom_id"] = nil
			default:
				capture["custom_id"] = o.custom
			}
			captures = append(captures, capture)
		}
		unit["payments"] = gin.H{"captures": captures}
	}
	return gin.H{"id": o.id, "intent": "CAPTURE", "status": o.status, "purchase_units": []gin.H{unit}}
}

type payPalFake struct {
	t                                                     *testing.T
	mu                                                    sync.Mutex
	calls, tokens, captures                               int
	byID                                                  map[string]*payPalFakeOrder
	creates                                               map[string]*payPalFakeOrder
	loseCreate, rejectToken, alreadyCaptured, badApproval bool
	signature, webhookRaw, decline                        string
}

func newPayPalFake(t *testing.T) *payPalFake {
	return &payPalFake{t: t, byID: make(map[string]*payPalFakeOrder), creates: make(map[string]*payPalFakeOrder), signature: "SUCCESS"}
}

func (f *payPalFake) RoundTrip(req *http.Request) (*http.Response, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	body, _ := io.ReadAll(req.Body)
	res := httptest.NewRecorder()
	reply := func(status int, payload gin.H) (*http.Response, error) {
		res.WriteHeader(status)
		_ = json.NewEncoder(res).Encode(payload)
		return res.Result(), nil
	}
	apiHost := "api-m.sandbox.example.test"
	approvalHost := "checkout.sandbox.example.test"
	if req.URL.Host == "api-m.live.example.test" {
		apiHost, approvalHost = "api-m.live.example.test", "checkout.live.example.test"
	}
	if req.URL.Scheme != "https" || req.URL.Host != apiHost {
		f.t.Error("request went to an unexpected endpoint", req.URL.Host)
		return reply(500, nil)
	}
	if req.URL.Path == "/v1/oauth2/token" {
		user, pass, ok := req.BasicAuth()
		if user != "fixture-client" || pass != "fixture-secret" || !ok ||
			string(body) != "grant_type=client_credentials" || req.Method != "POST" {
			f.t.Error("invalid OAuth request")
		}
		f.tokens++
		return reply(200, gin.H{"access_token": fmt.Sprintf("fixture-token-%d", f.tokens), "expires_in": 1800})
	}
	if f.rejectToken {
		f.rejectToken = false
		return reply(401, nil)
	}
	if req.Header.Get("Authorization") != fmt.Sprintf("Bearer fixture-token-%d", f.tokens) {
		f.t.Error("missing PayPal bearer token")
		return reply(401, nil)
	}
	switch req.URL.Path {
	case "/v1/notifications/verify-webhook-signature":
		const key = `"webhook_event":`
		if f.webhookRaw != "" && !bytes.HasSuffix(body, []byte(key+f.webhookRaw+"}")) {
			f.t.Error("verify did not preserve the original event")
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(body, &fields) != nil || string(fields["webhook_id"]) != `"fixture-webhook"` || len(fields) != 7 {
			f.t.Error("invalid webhook verification envelope")
		}
		return reply(200, gin.H{"verification_status": f.signature})
	case "/v2/checkout/orders":
		if req.Method != "POST" {
			return reply(405, nil)
		}
		key := req.Header.Get("PayPal-Request-Id")
		var data struct {
			Intent string `json:"intent"`
			Units  []struct {
				Custom string `json:"custom_id"`
				Amount struct {
					Currency string `json:"currency_code"`
					Value    string
				}
			} `json:"purchase_units"`
			Source struct {
				PayPal struct {
					Experience map[string]string `json:"experience_context"`
				}
			} `json:"payment_source"`
		}
		if json.Unmarshal(body, &data) != nil || data.Intent != "CAPTURE" || len(data.Units) != 1 {
			f.t.Error("invalid creation body")
			return reply(400, nil)
		}
		unit, experience := data.Units[0], data.Source.PayPal.Experience
		if key != "create-"+unit.Custom || req.Header.Get("Prefer") != "return=representation" ||
			unit.Amount.Currency != "USD" || experience["shipping_preference"] != "NO_SHIPPING" ||
			experience["user_action"] != "PAY_NOW" ||
			!strings.HasPrefix(experience["return_url"], "https://reader.example.test/") ||
			!strings.HasSuffix(experience["return_url"], "/me?paypal=return") ||
			strings.Replace(experience["return_url"], "=return", "=cancel", 1) != experience["cancel_url"] {
			f.t.Error("invalid create parameters")
			return reply(400, nil)
		}
		o := f.creates[key]
		if o == nil {
			o = &payPalFakeOrder{id: fmt.Sprintf("ORDER%d", len(f.byID)+1), local: unit.Custom,
				value: unit.Amount.Value, currency: "USD", status: "APPROVED", final: true}
			f.byID[o.id], f.creates[key] = o, o
		} else if o.value != unit.Amount.Value {
			f.t.Error("create retry changed the snapshotted amount")
		}
		if f.loseCreate {
			f.loseCreate = false
			return nil, errors.New("fixture lost create response")
		}
		if f.badApproval {
			approvalHost = "elsewhere.example.test"
		}
		return reply(201, gin.H{"id": o.id, "links": []gin.H{{"rel": "payer-action", "method": "GET",
			"href": "https://" + approvalHost + "/checkoutnow?token=" + o.id}}})
	}
	if id, ok := strings.CutPrefix(req.URL.Path, "/v2/checkout/orders/"); ok {
		id, capture := strings.CutSuffix(id, "/capture")
		o := f.byID[id]
		if o == nil {
			return reply(404, nil)
		}
		if capture {
			f.captures++
			if req.Method != "POST" || string(body) != "{}" || req.Header.Get("PayPal-Request-Id") != "capture-"+o.local {
				f.t.Error("capture omitted the stable request key or sent the wrong body")
				return reply(400, nil)
			}
			if f.decline != "" {
				return reply(422, gin.H{"details": []gin.H{{"issue": f.decline}}})
			}
			if o.captures != 0 || f.alreadyCaptured {
				o.status, o.capture, o.captures = "COMPLETED", "COMPLETED", 1
				return reply(422, gin.H{"details": []gin.H{{"issue": "ORDER_ALREADY_CAPTURED"}}})
			}
			o.status, o.capture, o.captures = "COMPLETED", "COMPLETED", 1
			return reply(201, o.representation())
		}
		return reply(200, o.representation())
	}
	if capture, ok := strings.CutPrefix(req.URL.Path, "/v2/payments/captures/"); ok {
		o := f.byID[strings.TrimSuffix(capture, "CAP")]
		if o != nil {
			return reply(200, gin.H{"id": capture, "custom_id": o.local,
				"supplementary_data": gin.H{"related_ids": gin.H{"order_id": o.id}}})
		}
	}
	return reply(404, nil)
}

func (f *payPalFake) complete(id, status string) {
	o := f.byID[id]
	o.status, o.capture, o.captures = "COMPLETED", status, 1
}

func payPalSettings(t *testing.T, environment, enabled string) {
	t.Helper()
	for key, value := range map[string]string{
		"PAYPAL_API_ORIGIN": "https://api-m." + environment + ".example.test", "PAYPAL_ENABLED": enabled, "PAYPAL_ENV": environment, "PAYPAL_CLIENT_ID": "fixture-client",
		"PAYPAL_CLIENT_SECRET": "fixture-secret", "PAYPAL_WEBHOOK_ID": "fixture-webhook",
		"PAYPAL_PLUS_USD_MINOR": "499", "PAYPAL_PRO_USD_MINOR": "1999",
		"GLOBAL_SITE_URL": "https://reader.example.test", "WEB3_PAYMENT_ENABLED": "false",
	} {
		t.Setenv(key, value)
	}
}

func testPayPal(db *pgxpool.Pool, fake *payPalFake) *payment.PayPal {
	environment := os.Getenv("PAYPAL_ENV")
	return payment.NewPayPalWithTestOrigins(db, fake, "https://api-m."+environment+".example.test", "https://checkout."+environment+".example.test")
}

func payPalRouter(a *globalReaderTest, f *payPalFake) {
	a.router = gin.New()
	service{db: a.db, paypal: testPayPal(a.db, f), payments: payment.New(a.db)}.routes(a.router)
}

func payPalReader(t *testing.T, a *globalReaderTest, email string) {
	t.Helper()
	a.token = strings.ReplaceAll(eventID()+eventID(), "-", "")
	if err := a.admin.QueryRow(a.ctx, fixture.GlobalReaderLegacyEmail, email).Scan(&a.id); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(a.ctx, q.CreateSession, tokenDigest(a.token), a.id); err != nil {
		t.Fatal(err)
	}
}

func payPalCreateOrder(t *testing.T, a *globalReaderTest, request, plan string) string {
	t.Helper()
	return a.request(t, "POST", "paypal/orders", gin.H{"request_id": request, "plan": plan, "locale": "en"}, 200, true)["orderId"].(string)
}

func payPalCapturePath(id string) string { return "paypal/orders/" + id + "/capture" }

func payPalRawRequest(a *globalReaderTest, method, path string, body []byte, session, global bool) *http.Request {
	req := httptest.NewRequest(method, "/api/v1/reader/"+path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if session {
		req.Header.Set("Authorization", "Bearer "+a.token)
		req.Header.Set("X-Reader-ID", a.id)
	}
	if global {
		req.Header.Set(globalContextHeader, "global-v1")
	}
	return req
}

func payPalWebhookRequest(a *globalReaderTest, body []byte) *http.Request {
	req := payPalRawRequest(a, "POST", "paypal/webhook", body, false, true)
	for _, name := range []string{"PAYPAL-AUTH-ALGO", "PAYPAL-CERT-URL", "PAYPAL-TRANSMISSION-ID",
		"PAYPAL-TRANSMISSION-SIG", "PAYPAL-TRANSMISSION-TIME"} {
		req.Header.Set(name, "fixture")
	}
	return req
}

func payPalRespond(t *testing.T, a *globalReaderTest, req *http.Request, status int) *httptest.ResponseRecorder {
	t.Helper()
	res := httptest.NewRecorder()
	a.router.ServeHTTP(res, req)
	if res.Code != status {
		t.Fatalf("%s %s got %d, want %d: %s", req.Method, req.URL.Path, res.Code, status, res.Body)
	}
	return res
}

func payPalEvent(id, kind string, resource gin.H) []byte {
	raw, _ := json.Marshal(resource)
	return []byte(fmt.Sprintf(" {\n  \"id\": %q, \"event_type\": %q, \"resource\": %s, \"text\": \"支払い <&>\"\n}\r\n", id, kind, raw))
}

func payPalSendEvent(t *testing.T, a *globalReaderTest, f *payPalFake, event []byte, status int) {
	t.Helper()
	f.webhookRaw = string(event)
	payPalRespond(t, a, payPalWebhookRequest(a, event), status)
}

func payPalNoEvent(t *testing.T, a *globalReaderTest, id string) {
	t.Helper()
	var exists bool
	if err := a.admin.QueryRow(a.ctx, "SELECT EXISTS(SELECT FROM paypal_webhook_events WHERE event_id=$1)", id).Scan(&exists); err != nil || exists {
		t.Fatalf("unexpected event %q: %t %v", id, exists, err)
	}
}

func TestPayPalMigrationAndPurchase(t *testing.T) {
	a := restrictedGlobalReader(t, true)
	var version int
	if err := a.db.QueryRow(a.ctx, "SELECT current_setting('server_version_num')::integer").Scan(&version); err != nil || version/10000 != 17 {
		t.Fatalf("expected PostgreSQL 17, got %d: %v", version, err)
	}
	payPalSettings(t, "sandbox", "true")
	f := newPayPalFake(t)
	payPalRouter(a, f)
	payPalReader(t, a, "buyer@example.test")
	var role string
	if err := a.db.QueryRow(a.ctx, "SELECT current_user").Scan(&role); err != nil || role != "reader_app" {
		t.Fatal(role, err)
	}
	request := eventID()
	input := gin.H{"request_id": request, "plan": "plus", "locale": "en"}
	a.request(t, "POST", "paypal/orders", input, 404, false)
	payPalRespond(t, a, payPalRawRequest(a, "POST", "paypal/orders", []byte("{}"), false, true), 401)
	payPalRespond(t, a, payPalRawRequest(a, "POST", "paypal/orders", []byte("{} {}"), true, true), 400)
	payPalRespond(t, a, payPalRawRequest(a, "POST", "paypal/orders", []byte(`{"plan":"plus","Plan":"pro"}`), true, true), 400)
	f.rejectToken, f.loseCreate = true, true
	a.request(t, "POST", "paypal/orders", input, 503, true)
	if f.tokens != 2 {
		t.Fatalf("expected one token refresh, got %d token requests", f.tokens)
	}
	t.Setenv("PAYPAL_PLUS_USD_MINOR", "599")
	payPalRouter(a, f)
	id := payPalCreateOrder(t, a, request, "plus")
	if len(f.creates) != 1 || f.byID[id].value != "4.99" {
		t.Fatalf("lost create did not recover the original snapshot: %+v", f.byID[id])
	}
	calls := f.calls
	if payPalCreateOrder(t, a, request, "plus") != id || f.calls != calls {
		t.Fatal("create retry requested a second approval")
	}
	input["locale"] = "ko"
	if reply := a.request(t, "POST", "paypal/orders", input, 409, true); reply["code"] != "request_conflict" {
		t.Fatal(reply)
	}
	input["locale"], input["plan"] = "en", "pro"
	a.request(t, "POST", "paypal/orders", input, 409, true)

	other := *a
	payPalReader(t, &other, "other@example.test")
	a.request(t, "POST", payPalCapturePath(id), gin.H{"arbitrary": true}, 400, true)
	other.request(t, "POST", payPalCapturePath(id), gin.H{}, 404, true)
	if f.calls != calls {
		t.Fatal("invalid or cross-account capture contacted PayPal")
	}
	if payPalCreateOrder(t, &other, request, "plus") == id || len(f.creates) != 2 {
		t.Fatal("request key was shared across accounts")
	}
	f.badApproval = true
	a.request(t, "POST", "paypal/orders", gin.H{"request_id": eventID(), "plan": "plus", "locale": "en"}, 422, true)
	f.badApproval = false
	for _, column := range []string{"id", "reader_id", "request_id", "environment", "plan", "amount_minor", "credits", "locale", "created_at"} {
		ident := pgx.Identifier{column}.Sanitize()
		if _, err := a.db.Exec(a.ctx, "UPDATE paypal_payment_orders SET "+ident+"="+ident+" WHERE paypal_order_id=$1", id); !payPalSQLState(err, "42501") {
			t.Errorf("snapshot column %s returned %v, want 42501", column, err)
		}
	}
	f.alreadyCaptured = true
	first := a.request(t, "POST", payPalCapturePath(id), gin.H{}, 200, true)["order"].(map[string]any)
	if first["status"] != "paid" || first["amountMinor"] != float64(499) || first["termHours"] != float64(720) {
		t.Fatal(first)
	}
	calls = f.calls
	repeat := a.request(t, "POST", payPalCapturePath(id), gin.H{}, 200, true)["order"].(map[string]any)
	if f.calls != calls || repeat["startsAt"] != first["startsAt"] || repeat["endsAt"] != first["endsAt"] {
		t.Fatal("repeat capture modified the committed pass")
	}
	input["plan"] = "plus"
	a.request(t, "POST", "paypal/orders", input, 409, true)
}

func payPalSQLState(err error, state string) bool {
	var e *pgconn.PgError
	return errors.As(err, &e) && e.Code == state
}

func TestPayPalCaptureEvidence(t *testing.T) {
	a := restrictedGlobalReader(t, false)
	payPalSettings(t, "sandbox", "true")
	f := newPayPalFake(t)
	payPalRouter(a, f)
	payPalReader(t, a, "evidence@example.test")
	for _, test := range []struct {
		name   string
		status int
		edit   func(*payPalFakeOrder)
	}{
		{"wrong currency", 422, func(o *payPalFakeOrder) { o.currency = "EUR" }},
		{"wrong amount", 422, func(o *payPalFakeOrder) { o.value = "4.98" }},
		{"scientific notation", 422, func(o *payPalFakeOrder) { o.value = "499e-2" }},
		{"fraction of a cent", 422, func(o *payPalFakeOrder) { o.value = "4.990" }},
		{"wrong unit custom id", 422, func(o *payPalFakeOrder) { o.local = eventID() }},
		{"wrong capture custom id", 422, func(o *payPalFakeOrder) { o.custom = eventID() }},
		{"null capture custom id", 422, func(o *payPalFakeOrder) { o.custom = "null" }},
		{"multiple captures", 422, func(o *payPalFakeOrder) { o.captures = 2 }},
		{"nonfinal capture", 422, func(o *payPalFakeOrder) { o.final = false }},
		{"pending capture", 202, func(o *payPalFakeOrder) { o.capture = "PENDING" }},
		{"declined capture", 422, func(o *payPalFakeOrder) { o.capture = "DECLINED" }},
		{"unapproved order", 409, func(o *payPalFakeOrder) { o.status, o.captures = "CREATED", 0 }},
		{"voided order", 409, func(o *payPalFakeOrder) { o.status, o.captures = "VOIDED", 0 }},
	} {
		t.Run(test.name, func(t *testing.T) {
			id := payPalCreateOrder(t, a, eventID(), "plus")
			f.complete(id, "COMPLETED")
			test.edit(f.byID[id])
			result := a.request(t, "POST", payPalCapturePath(id), gin.H{}, test.status, true)
			if test.status == 202 && result["order"].(map[string]any)["startsAt"] != nil {
				t.Fatal("pending capture received a paid period")
			}
			var captured bool
			if err := a.db.QueryRow(a.ctx, "SELECT captured_at IS NOT NULL FROM paypal_payment_orders WHERE paypal_order_id=$1", id).Scan(&captured); err != nil || captured {
				t.Fatal(captured, err)
			}
		})
	}
}

func TestPayPalWebhookRecoveryAndRevocation(t *testing.T) {
	a := restrictedGlobalReader(t, false)
	payPalSettings(t, "sandbox", "true")
	f := newPayPalFake(t)
	payPalRouter(a, f)
	payPalReader(t, a, "webhooks@example.test")
	const approved = "CHECKOUT.ORDER.APPROVED"
	const completed = "PAYMENT.CAPTURE.COMPLETED"
	const refunded = "PAYMENT.CAPTURE.REFUNDED"
	const reversed = "PAYMENT.CAPTURE.REVERSED"
	first := payPalCreateOrder(t, a, eventID(), "plus")
	approval := payPalEvent("approval1", approved, gin.H{"id": first})
	payPalRespond(t, a, payPalRawRequest(a, "POST", "paypal/webhook", approval, false, false), 404)
	wrongMethod := payPalWebhookRequest(a, approval)
	wrongMethod.Method = "GET"
	payPalRespond(t, a, wrongMethod, 405)
	query := payPalWebhookRequest(a, approval)
	query.URL.ForceQuery = true
	payPalRespond(t, a, query, 400)
	missing := payPalWebhookRequest(a, approval)
	missing.Header.Del("PAYPAL-CERT-URL")
	payPalRespond(t, a, missing, 400)
	duplicate := payPalWebhookRequest(a, approval)
	duplicate.Header.Add("PAYPAL-CERT-URL", "second")
	payPalRespond(t, a, duplicate, 400)
	oversized := payPalWebhookRequest(a, bytes.Repeat([]byte("x"), payment.PayPalWebhookLimit+1))
	oversized.ContentLength = -1
	payPalRespond(t, a, oversized, 413)
	payPalRespond(t, a, payPalWebhookRequest(a, []byte("{\"a\":\"\xff\"}")), 400)

	f.signature = "FAILURE"
	payPalSendEvent(t, a, f, approval, 403)
	payPalNoEvent(t, a, "approval1")
	f.signature = "UNKNOWN"
	payPalSendEvent(t, a, f, approval, 503)
	payPalNoEvent(t, a, "approval1")
	f.signature = "SUCCESS"
	// Deny the write after event insertion to prove transaction rollback.
	if _, err := a.admin.Exec(a.ctx, "REVOKE UPDATE (captured_at) ON paypal_payment_orders FROM reader_app"); err != nil {
		t.Fatal(err)
	}
	payPalSendEvent(t, a, f, approval, 503)
	payPalNoEvent(t, a, "approval1")
	if _, err := a.admin.Exec(a.ctx, "GRANT UPDATE (captured_at) ON paypal_payment_orders TO reader_app"); err != nil {
		t.Fatal(err)
	}
	payPalSendEvent(t, a, f, approval, 204)
	payPalSendEvent(t, a, f, approval, 204)
	if f.captures != 1 {
		t.Fatal("approved event did not capture exactly once")
	}
	var eventCount int
	if err := a.admin.QueryRow(a.ctx, "SELECT count(*) FROM paypal_webhook_events WHERE event_id='approval1'").Scan(&eventCount); err != nil || eventCount != 1 {
		t.Fatal("approved event was not recorded exactly once", eventCount, err)
	}
	if got := a.request(t, "GET", "membership", nil, 200, true); got["plan"] != "plus" || got["credits"] != float64(125) {
		t.Fatal(got)
	}

	second := payPalCreateOrder(t, a, eventID(), "pro")
	f.complete(second, "COMPLETED")
	payPalSendEvent(t, a, f, payPalEvent("conflict", completed, gin.H{
		"id": second + "CAP", "custom_id": f.byID[first].local,
		"supplementary_data": gin.H{"related_ids": gin.H{"order_id": second}},
	}), 503)
	payPalNoEvent(t, a, "conflict")
	payPalSendEvent(t, a, f, payPalEvent("completion2", completed, gin.H{"id": second + "CAP"}), 204)

	refund := payPalEvent("refund1", refunded, gin.H{
		"id": "REFUNDDISTINCT1", "amount": gin.H{"currency_code": "USD", "value": "0.01"},
		"links": []gin.H{{"rel": "up", "href": "https://api.sandbox.example.test/v2/payments/captures/" + first + "CAP"}},
	})
	payPalSendEvent(t, a, f, refund, 204)
	payPalSendEvent(t, a, f, refund, 204)
	a.request(t, "POST", payPalCapturePath(first), gin.H{}, 409, true)
	payPalSendEvent(t, a, f, payPalEvent("reverse2", reversed, gin.H{"id": second + "CAP", "custom_id": f.byID[second].local}), 204)
	if got := a.request(t, "GET", "membership", nil, 200, true); got["plan"] != "free" {
		t.Fatal(got)
	}

	third := payPalCreateOrder(t, a, eventID(), "plus")
	f.complete(third, "COMPLETED")
	related := gin.H{"related_ids": gin.H{"order_id": third, "capture_id": third + "CAP"}}
	payPalSendEvent(t, a, f, payPalEvent("refund3", refunded, gin.H{
		"id": "REFUNDDISTINCT3", "amount": gin.H{"currency_code": "USD", "value": "0.50"},
		"supplementary_data": related,
	}), 204)
	payPalSendEvent(t, a, f, payPalEvent("completion3", completed, gin.H{"id": third + "CAP", "supplementary_data": related}), 204)
	payPalSendEvent(t, a, f, payPalEvent("approval3", approved, gin.H{"id": third}), 204)
	reply := a.request(t, "POST", payPalCapturePath(third), gin.H{}, 409, true)
	if reply["code"] != "paypal_refunded" {
		t.Fatal(reply)
	}
	rows := a.request(t, "GET", "paypal/orders", nil, 200, true)["orders"].([]any)
	order := rows[0].(map[string]any)
	if order["orderId"] != third || order["status"] != "refunded" || order["startsAt"] != nil || order["refundedAt"] == nil {
		t.Fatal(order)
	}

	fourth := payPalCreateOrder(t, a, eventID(), "plus")
	f.byID[fourth].status = "VOIDED"
	payPalSendEvent(t, a, f, payPalEvent("void4", "CHECKOUT.PAYMENT-APPROVAL.REVERSED", gin.H{"order_id": fourth}), 204)
	reply = a.request(t, "POST", payPalCapturePath(fourth), gin.H{}, 409, true)
	if reply["code"] != "order_finalized" {
		t.Fatal(reply)
	}

	f.loseCreate = true
	a.request(t, "POST", "paypal/orders", gin.H{"request_id": eventID(), "plan": "plus", "locale": "en"}, 503, true)
	fifth := "ORDER5"
	f.complete(fifth, "REFUNDED")
	payPalSendEvent(t, a, f, payPalEvent("completion5", completed, gin.H{"id": fifth + "CAP",
		"custom_id": f.byID[fifth].local, "supplementary_data": gin.H{"related_ids": gin.H{"order_id": fifth}},
	}), 204)
	a.request(t, "POST", payPalCapturePath(fifth), gin.H{}, 409, true)
}

func TestPayPalRefundMerchantReference(t *testing.T) {
	for _, name := range []string{"merchant reference", "different order UUID", "local UUID without parent"} {
		t.Run(name, func(t *testing.T) {
			a := restrictedGlobalReader(t, false)
			payPalSettings(t, "sandbox", "true")
			f := newPayPalFake(t)
			payPalRouter(a, f)
			payPalReader(t, a, "refund-reference@example.test")

			id := payPalCreateOrder(t, a, eventID(), "plus")
			a.request(t, "POST", payPalCapturePath(id), gin.H{}, 200, true)
			if got := a.request(t, "GET", "membership", nil, 200, true); got["plan"] != "plus" {
				t.Fatal(got)
			}

			captureURL := "https://api.sandbox.example.test/v2/payments/captures/" + id + "CAP"
			const refunded = "PAYMENT.CAPTURE.REFUNDED"
			amount := gin.H{"currency_code": "USD", "value": "0.01"}
			payPalSendEvent(t, a, f, payPalEvent("capture-shaped", refunded, gin.H{
				"id": id + "CAP", "status": "REFUNDED", "amount": amount, "custom_id": "MERCHANT-REFUND-42",
				"links": []gin.H{{"rel": "self", "href": captureURL}},
			}), 503)
			payPalNoEvent(t, a, "capture-shaped")

			resource := gin.H{
				"id": "REFUNDDISTINCT", "amount": amount, "custom_id": "MERCHANT-REFUND-42",
				"links": []gin.H{{"rel": "up", "href": captureURL}},
			}
			switch name {
			case "different order UUID":
				other := payPalCreateOrder(t, a, eventID(), "pro")
				resource["custom_id"] = f.byID[other].local
			case "local UUID without parent":
				delete(resource, "links")
				resource["custom_id"] = f.byID[id].local
				payPalSendEvent(t, a, f, payPalEvent("merchant-refund", refunded, resource), 503)
				payPalNoEvent(t, a, "merchant-refund")
				f.complete(id, "PARTIALLY_REFUNDED")
			}

			event := payPalEvent("merchant-refund", refunded, resource)
			for range 2 {
				payPalSendEvent(t, a, f, event, 204)
				if got := a.request(t, "GET", "membership", nil, 200, true); got["plan"] != "free" {
					t.Fatal(got)
				}
				var status string
				err := a.db.QueryRow(a.ctx, "SELECT status FROM paypal_payment_orders WHERE paypal_order_id=$1", id).Scan(&status)
				if err != nil || status != "refunded" {
					t.Fatal(status, err)
				}
			}
		})
	}
}

func TestPayPalConcurrentFulfillment(t *testing.T) {
	a := restrictedGlobalReader(t, false)
	payPalSettings(t, "sandbox", "true")
	f := newPayPalFake(t)
	payPalRouter(a, f)
	payPalReader(t, a, "races@example.test")
	first := payPalCreateOrder(t, a, eventID(), "plus")
	second := payPalCreateOrder(t, a, eventID(), "pro")
	firstEvent := payPalEvent("race1", "CHECKOUT.ORDER.APPROVED", gin.H{"id": first})
	requests := []*http.Request{
		payPalRawRequest(a, "POST", payPalCapturePath(first), []byte("{}"), true, true),
		payPalRawRequest(a, "POST", payPalCapturePath(second), []byte("{}"), true, true),
		payPalWebhookRequest(a, firstEvent),
		payPalWebhookRequest(a, firstEvent),
	}
	type result struct {
		index  int
		status int
		body   string
	}
	results := make(chan result, len(requests))
	start := make(chan struct{})
	for i, req := range requests {
		go func() {
			<-start
			res := httptest.NewRecorder()
			a.router.ServeHTTP(res, req)
			results <- result{i, res.Code, res.Body.String()}
		}()
	}
	close(start)
	for range requests {
		got := <-results
		want := 200
		if got.index >= 2 {
			want = 204
		}
		if got.status != want {
			t.Errorf("concurrent request %d: got %d, want %d: %s", got.index, got.status, want, got.body)
		}
	}
	history := a.request(t, "GET", "paypal/orders", nil, 200, true)["orders"].([]any)
	sort.Slice(history, func(i, j int) bool {
		return history[i].(map[string]any)["startsAt"].(string) < history[j].(map[string]any)["startsAt"].(string)
	})
	if len(history) != 2 || history[0].(map[string]any)["endsAt"] != history[1].(map[string]any)["startsAt"] {
		t.Fatal("periods are not consecutive", history)
	}
	for _, raw := range history {
		o := raw.(map[string]any)
		start, _ := time.Parse(time.RFC3339Nano, o["startsAt"].(string))
		end, _ := time.Parse(time.RFC3339Nano, o["endsAt"].(string))
		if end.Sub(start) != 720*time.Hour {
			t.Fatal(o)
		}
	}
}

func payPalEqualTime(a, b string) bool {
	first, firstErr := time.Parse(time.RFC3339Nano, a)
	second, secondErr := time.Parse(time.RFC3339Nano, b)
	return firstErr == nil && secondErr == nil && first.Equal(second)
}

func TestPayPalEnvironmentOnOneConnection(t *testing.T) {
	a := restrictedGlobalReader(t, false)
	cfg := a.db.Config()
	cfg.MaxConns = 1
	db, err := pgxpool.NewWithConfig(a.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	a.db = db
	f := newPayPalFake(t)
	payPalReader(t, a, "matrix@example.test")
	if _, err := a.admin.Exec(a.ctx, "UPDATE reader_plans SET shelf_limit=1 WHERE id='free'"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.admin.Exec(a.ctx, fixture.SeedQuotaDays, a.id, 20); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FOLIO_READER_AI_QUOTA", "enabled")

	var connection int
	if err := db.QueryRow(a.ctx, "SELECT pg_backend_pid()").Scan(&connection); err != nil {
		t.Fatal(err)
	}
	checkConnection := func() {
		t.Helper()
		var actual int
		var leaked bool
		err := db.QueryRow(a.ctx, "SELECT pg_backend_pid(), coalesce(current_setting('folio.paypal_sandbox',true)='on',false)").Scan(&actual, &leaked)
		if err != nil || actual != connection || leaked {
			t.Fatalf("connection %d, expected %d, sandbox leaked %t: %v", actual, connection, leaked, err)
		}
	}
	checkQuota := func(global, sandbox bool, period string, quotaErr error) {
		t.Helper()
		ctx := a.ctx
		if global {
			ctx = account.WithPayPalSandbox(account.WithGlobal(ctx, false), sandbox)
		}
		if err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			actual, err := readerquota.CreditPeriod(ctx, tx, a.id)
			want, parseErr := time.Parse(time.RFC3339Nano, period)
			if err != nil || parseErr != nil || !actual.Equal(want) {
				return fmt.Errorf("quota period %s, expected %s: %v / %v", actual, period, err, parseErr)
			}
			if err := readerquota.Reserve(ctx, tx, a.id); !errors.Is(err, quotaErr) {
				return fmt.Errorf("quota reserve got %v, want %v", err, quotaErr)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		checkConnection()
	}
	views := func(global bool, plan string, paypal bool) gin.H {
		t.Helper()
		sub := a.request(t, "GET", "membership", nil, 200, global)
		state := a.request(t, "GET", "state", nil, 200, global)
		if sub["plan"] != plan || state["plan"] != plan || (global && sub["paypalAvailable"] != paypal) {
			t.Fatalf("unexpected views: %v / %v", sub, state)
		}
		checkConnection()
		return sub
	}
	bookmark := func(path string) gin.H {
		return gin.H{"href": "/story/" + path, "title": "fixture", "work": "fixture", "saved": true}
	}
	payPalSettings(t, "sandbox", "true")
	payPalRouter(a, f)
	free := views(false, "free", false)
	a.request(t, "POST", "bookmark", bookmark("domestic"), 204, false)
	id := payPalCreateOrder(t, a, eventID(), "plus")
	capture := a.request(t, "POST", payPalCapturePath(id), gin.H{}, 200, true)["order"].(map[string]any)
	sandboxStart := capture["startsAt"].(string)
	if got := views(true, "plus", true); !payPalEqualTime(got["periodStart"].(string), sandboxStart) || got["paymentAvailable"] != false {
		t.Fatal(got)
	}
	a.request(t, "POST", "bookmark", bookmark("sandbox"), 204, true)
	a.request(t, "POST", "merge", gin.H{"choice": "merge", "bookmarks": []gin.H{bookmark("sandbox-merge")}}, 204, true)
	var shelf, formal int
	if err := a.admin.QueryRow(a.ctx, "SELECT (SELECT count(*) FROM reader_bookmarks WHERE reader_id=$1),(SELECT count(*) FROM reader_paid_periods WHERE reader_id=$1)", a.id).Scan(&shelf, &formal); err != nil || shelf != 3 || formal != 0 {
		t.Fatal(shelf, formal, err)
	}
	checkQuota(true, true, sandboxStart, nil)
	views(false, "free", false)
	checkQuota(false, false, free["periodStart"].(string), readerquota.ErrExhausted)

	t.Setenv("PAYPAL_ENABLED", "false")
	payPalRouter(a, f)
	views(true, "free", false)
	a.request(t, "POST", "bookmark", bookmark("disabled-sandbox"), 409, true)
	a.request(t, "POST", payPalCapturePath(id), gin.H{}, 503, true)
	payPalSendEvent(t, a, f, payPalEvent("disabled-sandbox", "PAYMENT.CAPTURE.COMPLETED", gin.H{"id": id + "CAP"}), 503)
	if rows := a.request(t, "GET", "paypal/orders", nil, 200, true)["orders"].([]any); len(rows) != 0 {
		t.Fatal(rows)
	}

	payPalSettings(t, "live", "true")
	payPalRouter(a, f)
	views(true, "free", true)
	checkQuota(true, false, free["periodStart"].(string), readerquota.ErrExhausted)
	a.request(t, "POST", "bookmark", bookmark("pre-live"), 409, true)
	liveID := payPalCreateOrder(t, a, eventID(), "pro")
	live := a.request(t, "POST", payPalCapturePath(liveID), gin.H{}, 200, true)["order"].(map[string]any)
	liveStart := live["startsAt"].(string)
	liveTime, _ := time.Parse(time.RFC3339Nano, liveStart)
	if time.Since(liveTime) > time.Minute || live["environment"] != "live" {
		t.Fatal("a sandbox pass delayed the live pass", live)
	}
	views(true, "pro", true)
	views(false, "pro", false)
	a.request(t, "POST", "bookmark", bookmark("live"), 204, true)
	checkQuota(true, false, liveStart, nil)
	checkQuota(false, false, liveStart, nil)
	// Leave one live order for completion after sales are disabled.
	pending := payPalCreateOrder(t, a, eventID(), "plus")
	approvedID := payPalCreateOrder(t, a, eventID(), "plus")
	for range 20 {
		payPalCreateOrder(t, a, eventID(), "plus")
	}
	history := a.request(t, "GET", "paypal/orders", nil, 200, true)["orders"].([]any)
	if len(history) != 20 {
		t.Fatal("history limit", len(history))
	}
	for _, item := range history {
		row := item.(map[string]any)
		if row["orderId"] == id || row["environment"] != "live" {
			t.Fatal(row)
		}
	}

	t.Setenv("PAYPAL_ENABLED", "false")
	payPalRouter(a, f)
	views(true, "pro", false)
	checkQuota(true, false, liveStart, nil)
	if history := a.request(t, "GET", "paypal/orders", nil, 200, true)["orders"].([]any); len(history) != 20 {
		t.Fatal("live history disappeared after stopping sales")
	}
	a.request(t, "POST", payPalCapturePath(pending), gin.H{}, 503, true)
	calls := f.captures
	payPalSendEvent(t, a, f, payPalEvent("no-new-capture", "CHECKOUT.ORDER.APPROVED", gin.H{"id": approvedID}), 204)
	if f.captures != calls {
		t.Fatal("stopped sales initiated a capture")
	}
	f.complete(pending, "COMPLETED")
	payPalSendEvent(t, a, f, payPalEvent("stopped-but-paid", "PAYMENT.CAPTURE.COMPLETED", gin.H{"id": pending + "CAP"}), 204)
	if err := a.admin.QueryRow(a.ctx, "SELECT count(*) FROM reader_paid_periods WHERE reader_id=$1", a.id).Scan(&formal); err != nil || formal != 2 {
		t.Fatal("live passes absent from the formal ledger", formal, err)
	}
	payPalSendEvent(t, a, f, payPalEvent("stopped-reversal", "PAYMENT.CAPTURE.REVERSED", gin.H{"id": liveID + "CAP"}), 204)
	if err := a.admin.QueryRow(a.ctx, "SELECT count(*) FROM reader_paid_periods WHERE reader_id=$1", a.id).Scan(&formal); err != nil || formal != 1 {
		t.Fatal("stopping sales prevented live revocation", formal, err)
	}
	views(true, "free", false)
	checkConnection()
}

func TestPayPalNoCredentialFallback(t *testing.T) {
	for _, change := range []struct{ key, value string }{
		{"PAYPAL_ENABLED", "True"}, {"PAYPAL_ENV", "SANDBOX"}, {"PAYPAL_CLIENT_ID", " "},
		{"PAYPAL_CLIENT_SECRET", "bad\tvalue"}, {"PAYPAL_WEBHOOK_ID", ""},
		{"PAYPAL_PLUS_USD_MINOR", "0"}, {"PAYPAL_PRO_USD_MINOR", "+1999"},
		{"PAYPAL_PRO_USD_MINOR", "100000000"}, {"GLOBAL_SITE_URL", ""},
		{"GLOBAL_SITE_URL", "https://reader.example.test/not-origin"},
	} {
		t.Run(change.key+"="+change.value, func(t *testing.T) {
			payPalSettings(t, "sandbox", "true")
			t.Setenv("SITE_URL", "https://reader.example.test")
			t.Setenv(change.key, change.value)
			service := testPayPal(nil, &payPalFake{})
			if offers, err := service.Offers(t.Context()); err != nil || len(offers) != 0 {
				t.Fatal(offers, err)
			}
		})
	}
}

func TestPayPalGlobalModeRoutes(t *testing.T) {
	t.Setenv("FOLIO_GLOBAL_READER", "true")
	a := restrictedGlobalReader(t, false)
	payPalSettings(t, "sandbox", "true")
	payPalRouter(a, newPayPalFake(t))
	payPalReader(t, a, "dedicated@example.test")

	history := "/api/v1/global-reader/paypal/orders"
	payPalRespond(t, a, httptest.NewRequest(http.MethodGet, history, nil), 401)
	req := httptest.NewRequest(http.MethodGet, history, nil)
	req.Header.Set("Authorization", "Bearer "+a.token)
	payPalRespond(t, a, req, 200)
	payPalRespond(t, a, httptest.NewRequest(http.MethodGet, "/api/v1/reader/paypal/orders", nil), 404)

	req = httptest.NewRequest(http.MethodPost, "/api/v1/global-reader/paypal/webhook", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	payPalRespond(t, a, req, 400)
}

func TestPayPalProductionRejectsUnrecognizedAPIOrigin(t *testing.T) {
	payPalSettings(t, "sandbox", "true")
	// The same origin used by the synthetic client must fail in the production constructor.
	client := payment.NewPayPal(nil, &payPalFake{})
	offers, err := client.Offers(t.Context())
	if err != nil || len(offers) != 0 {
		t.Fatal(offers, err)
	}
}
