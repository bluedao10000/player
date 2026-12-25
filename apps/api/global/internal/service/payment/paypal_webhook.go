package payment

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	q "folio.local/apps/api/global/internal/repository/queries/billing"
	"github.com/jackc/pgx/v5"
)

const (
	paypalApproved         = "CHECKOUT.ORDER.APPROVED"
	paypalApprovalReversed = "CHECKOUT.PAYMENT-APPROVAL.REVERSED"
	paypalCompleted        = "PAYMENT.CAPTURE.COMPLETED"
	paypalRefunded         = "PAYMENT.CAPTURE.REFUNDED"
	paypalReversed         = "PAYMENT.CAPTURE.REVERSED"
)

var paypalSignatureFields = []struct{ header, field string }{
	{"PAYPAL-AUTH-ALGO", "auth_algo"},
	{"PAYPAL-CERT-URL", "cert_url"},
	{"PAYPAL-TRANSMISSION-ID", "transmission_id"},
	{"PAYPAL-TRANSMISSION-SIG", "transmission_sig"},
	{"PAYPAL-TRANSMISSION-TIME", "transmission_time"},
}

const PayPalWebhookLimit = 262144

type paypalWebhook struct {
	ID       string         `json:"id"`
	Type     string         `json:"event_type"`
	Resource paypalResource `json:"resource"`
}

type paypalResource struct {
	ID       string       `json:"id"`
	OrderID  string       `json:"order_id"`
	Status   string       `json:"status"`
	CustomID string       `json:"custom_id"`
	Amount   paypalMoney  `json:"amount"`
	Links    []paypalLink `json:"links"`
	Units    []paypalUnit `json:"purchase_units"`
	Related  struct {
		IDs struct {
			OrderID   string `json:"order_id"`
			CaptureID string `json:"capture_id"`
		} `json:"related_ids"`
	} `json:"supplementary_data"`
}

func webhookText(value string) bool {
	return value != "" && utf8.RuneCountInString(value) <= 128 &&
		strings.TrimSpace(value) == value && strings.IndexFunc(value, unicode.IsControl) < 0
}

func payPalSignatureEnvelope(headers http.Header, webhookID string, raw []byte) ([]byte, error) {
	fields := map[string]string{"webhook_id": webhookID}
	for _, field := range paypalSignatureFields {
		values := headers.Values(field.header)
		if len(values) != 1 || strings.TrimSpace(values[0]) == "" || len(values[0]) > 4096 ||
			strings.Contains(values[0], ",") || strings.IndexFunc(values[0], unicode.IsControl) >= 0 {
			return nil, ErrInvalid
		}
		fields[field.field] = values[0]
	}
	prefix, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	var envelope bytes.Buffer
	envelope.Write(prefix[:len(prefix)-1])
	envelope.WriteString(`,"webhook_event":`)
	envelope.Write(raw)
	envelope.WriteByte('}')
	return envelope.Bytes(), nil
}

type paypalEventRecord struct {
	environment string
	kind        string
	order       *string
}

func readPayPalEvent(row pgx.Row) (paypalEventRecord, error) {
	var event paypalEventRecord
	err := row.Scan(&event.environment, &event.kind, &event.order)
	return event, err
}

func (s *PayPal) insertPayPalEvent(ctx context.Context, tx pgx.Tx, event paypalWebhook, order *string) (bool, error) {
	var id string
	err := tx.QueryRow(ctx, q.PayPalInsertWebhook, event.ID, s.env, event.Type, order).Scan(&id)
	if !errors.Is(err, pgx.ErrNoRows) {
		return err == nil, err
	}
	existing, err := readPayPalEvent(tx.QueryRow(ctx, q.PayPalWebhookEvent, event.ID))
	if err != nil {
		return false, err
	}
	if existing.environment != s.env || existing.kind != event.Type ||
		(existing.order == nil) != (order == nil) || (order != nil && *existing.order != *order) {
		return false, ErrPayPalMismatch
	}
	return false, nil
}

func (s *PayPal) Webhook(ctx context.Context, headers http.Header, raw []byte) error {
	var event paypalWebhook
	if len(raw) > PayPalWebhookLimit || !decodePayPalObject(raw, &event) {
		return ErrInvalid
	}
	webhookID := ""
	if s != nil {
		webhookID = s.webhookID
	}
	envelope, err := payPalSignatureEnvelope(headers, webhookID, raw)
	if err != nil {
		return err
	}
	if s == nil || !s.configured {
		return ErrUnavailable
	}
	var selling bool
	if s.env == "sandbox" || event.Type == paypalApproved {
		offers, err := s.Offers(ctx)
		if err != nil {
			return err
		}
		selling = len(offers) != 0
		if s.env == "sandbox" && !selling {
			return ErrUnavailable
		}
	}
	status, response, err := s.call(ctx, http.MethodPost, "/v1/notifications/verify-webhook-signature", "", envelope)
	var result struct {
		Status string `json:"verification_status"`
	}
	if err != nil || status != 200 || !decodePayPalObject(response, &result) {
		return ErrUnavailable
	}
	switch result.Status {
	case "FAILURE":
		return ErrPayPalSignature
	case "SUCCESS":
	default:
		return ErrUnavailable
	}
	if !webhookText(event.ID) || !webhookText(event.Type) {
		return ErrInvalid
	}

	record, err := readPayPalEvent(s.db.QueryRow(ctx, q.PayPalWebhookEvent, event.ID))
	if err == nil {
		if record.environment != s.env || record.kind != event.Type {
			return ErrPayPalMismatch
		}
		return nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	switch event.Type {
	case paypalApproved, paypalApprovalReversed, paypalCompleted, paypalRefunded, paypalReversed:
	default:
		return s.recordPayPalEvent(ctx, event)
	}
	if event.Type == paypalApproved && !selling {
		return s.recordPayPalEvent(ctx, event)
	}
	order, resolution, err := s.resolvePayPalEvent(ctx, event)
	if err != nil {
		// A signed event with inconclusive evidence is eligible for redelivery.
		return ErrUnavailable
	}
	return s.withOrderLock(ctx, order, func(tx pgx.Tx, locked PayPalOrder) error {
		if !resolution.matches(locked) {
			return ErrPayPalMismatch
		}
		inserted, err := s.insertPayPalEvent(ctx, tx, event, &order.ID)
		if err != nil || !inserted || resolution.status == "" {
			return err
		}
		return applyResolution(ctx, tx, &locked, resolution)
	})
}

func (s *PayPal) recordPayPalEvent(ctx context.Context, event paypalWebhook) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		_, err := s.insertPayPalEvent(ctx, tx, event, nil)
		return err
	})
}

type paypalEvidence struct {
	order   string
	capture string
	local   string
}

func mergePayPalID(dst *string, value string, pattern func(string) bool) bool {
	if value == "" {
		return true
	}
	if !pattern(value) || (*dst != "" && *dst != value) {
		return false
	}
	*dst = value
	return true
}

func (s *PayPal) upID(link paypalLink, prefix string) string {
	u := paypalURL(link.Href)
	if u == nil || u.RawPath != "" || u.RawQuery != "" || u.ForceQuery || !strings.HasPrefix(u.Path, prefix) ||
		(link.Method != "" && link.Method != "GET") {
		return ""
	}
	origin := u.Scheme + "://" + u.Host
	if origin != s.api && origin != strings.Replace(s.api, "api-m.", "api.", 1) {
		return ""
	}
	id := strings.TrimPrefix(u.Path, prefix)
	if !paypalCaptureID.MatchString(id) {
		return ""
	}
	return id
}

const (
	paypalCaptureAPI = "/v2/payments/captures/"
	paypalRefundAPI  = "/v2/payments/refunds/"
)

func (s *PayPal) addEvidence(e *paypalEvidence, resource paypalResource, kind string) error {
	// A refund has its own merchant reference. A capture resource instead
	// carries the original purchase reference and has a canonical self link.
	captureResource := false
	if kind == paypalRefunded && resource.ID != "" {
		for _, link := range resource.Links {
			if link.Rel == "self" && s.upID(link, paypalCaptureAPI) == resource.ID {
				captureResource = true
				break
			}
		}
	}
	if ((kind != paypalRefunded || captureResource) && !mergePayPalID(&e.local, resource.CustomID, orderID.MatchString)) ||
		(captureResource && !mergePayPalID(&e.capture, resource.ID, paypalCaptureID.MatchString)) ||
		!mergePayPalID(&e.order, resource.OrderID, paypalOrderID.MatchString) ||
		!mergePayPalID(&e.order, resource.Related.IDs.OrderID, paypalOrderID.MatchString) ||
		!mergePayPalID(&e.capture, resource.Related.IDs.CaptureID, paypalCaptureID.MatchString) {
		return ErrPayPalMismatch
	}
	switch kind {
	case paypalApproved, paypalApprovalReversed:
		if (kind == paypalApproved || e.order == "") &&
			!mergePayPalID(&e.order, resource.ID, paypalOrderID.MatchString) {
			return ErrPayPalMismatch
		}
		if len(resource.Units) > 1 {
			return ErrPayPalMismatch
		}
		if len(resource.Units) == 1 && !mergePayPalID(&e.local, resource.Units[0].CustomID, orderID.MatchString) {
			return ErrPayPalMismatch
		}
	case paypalCompleted, paypalReversed:
		if !paypalCaptureID.MatchString(resource.ID) || !mergePayPalID(&e.capture, resource.ID, paypalCaptureID.MatchString) {
			return ErrPayPalMismatch
		}
	}
	for _, link := range resource.Links {
		if link.Rel != "up" {
			continue
		}
		if !mergePayPalID(&e.capture, s.upID(link, paypalCaptureAPI), paypalCaptureID.MatchString) ||
			!mergePayPalID(&e.order, s.upID(link, paypalOrderAPI+"/"), paypalOrderID.MatchString) {
			return ErrPayPalMismatch
		}
	}
	return nil
}

func (s *PayPal) findPayPalEventOrder(ctx context.Context, e paypalEvidence) (PayPalOrder, error) {
	rows, err := s.db.Query(ctx, q.PayPalFindOrder, s.env, optionalPayPalID(e.local),
		optionalPayPalID(e.order), optionalPayPalID(e.capture))
	if err != nil {
		return PayPalOrder{}, err
	}
	defer rows.Close()
	var order PayPalOrder
	found := false
	for rows.Next() {
		if found {
			return PayPalOrder{}, ErrPayPalMismatch
		}
		order, err = scanPayPalOrder(rows)
		if err != nil {
			return PayPalOrder{}, err
		}
		found = true
	}
	if err := rows.Err(); err != nil {
		return PayPalOrder{}, err
	}
	if !found {
		return PayPalOrder{}, pgx.ErrNoRows
	}
	if (e.local != "" && e.local != order.ID) ||
		(e.order != "" && order.OrderID != nil && e.order != *order.OrderID) ||
		(e.capture != "" && order.captureID != nil && e.capture != *order.captureID) {
		return PayPalOrder{}, ErrPayPalMismatch
	}
	return order, nil
}

func (s *PayPal) getPayPalResource(ctx context.Context, prefix, id string) (paypalResource, error) {
	var resource paypalResource
	if !paypalCaptureID.MatchString(id) {
		return resource, ErrPayPalMismatch
	}
	status, raw, err := s.call(ctx, http.MethodGet, prefix+id, "", nil)
	if err == nil && status == http.StatusNotFound {
		return resource, ErrNotFound
	}
	if err != nil || status != 200 || !decodePayPalObject(raw, &resource) || resource.ID != id {
		return resource, ErrUnavailable
	}
	return resource, nil
}

func (s *PayPal) resolvePayPalEvent(ctx context.Context, event paypalWebhook) (PayPalOrder, paypalResolution, error) {
	var evidence paypalEvidence
	var resolution paypalResolution
	resource := event.Resource
	kind := event.Type
	if err := s.addEvidence(&evidence, resource, kind); err != nil {
		return PayPalOrder{}, resolution, err
	}
	signedRefund := kind == paypalRefunded
	refundReferenceOnly := false
	if signedRefund {
		if evidence.capture == "" || resource.Amount.Value == "" {
			refund, err := s.getPayPalResource(ctx, paypalRefundAPI, resource.ID)
			switch {
			case err == nil:
				if err := s.addEvidence(&evidence, refund, kind); err != nil {
					return PayPalOrder{}, resolution, err
				}
				if resource.Amount.Value == "" {
					resource.Amount = refund.Amount
				}
			case !errors.Is(err, ErrNotFound):
				return PayPalOrder{}, resolution, err
			}
		}
		if _, ok := resource.Amount.minor(); !ok {
			return PayPalOrder{}, resolution, ErrPayPalMismatch
		}
		if evidence.capture == "" && evidence.order == "" {
			if !orderID.MatchString(resource.CustomID) {
				return PayPalOrder{}, resolution, ErrPayPalMismatch
			}
			// Use the reference to locate a candidate. Without a parent ID,
			// PayPal's canonical capture must independently confirm revocation.
			evidence.local = resource.CustomID
			refundReferenceOnly = true
		}
	}
	order, err := s.findPayPalEventOrder(ctx, evidence)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return order, resolution, err
	}
	if evidence.order == "" && order.OrderID != nil {
		evidence.order = *order.OrderID
	}
	if evidence.order == "" && evidence.capture != "" {
		capture, err := s.getPayPalResource(ctx, paypalCaptureAPI, evidence.capture)
		if err != nil {
			return order, resolution, err
		}
		if err := s.addEvidence(&evidence, capture, paypalCompleted); err != nil {
			return order, resolution, err
		}
	}
	remote, err := s.getOrder(ctx, evidence.order)
	if err != nil {
		return order, resolution, err
	}
	if len(remote.Units) != 1 || !orderID.MatchString(remote.Units[0].CustomID) ||
		!mergePayPalID(&evidence.local, remote.Units[0].CustomID, orderID.MatchString) {
		return order, resolution, ErrPayPalMismatch
	}
	order, err = s.findPayPalEventOrder(ctx, evidence)
	if err != nil {
		return order, resolution, err
	}
	if !remote.matches(order, evidence.order) {
		return order, resolution, ErrPayPalMismatch
	}
	resolution.orderID = evidence.order
	switch kind {
	case paypalApproved:
		if order.Status != "pending" {
			return order, resolution, nil
		}
		resolution, err = s.captureRemote(ctx, order, remote, evidence.order)
		return order, resolution, err
	case paypalApprovalReversed:
		if remote.Status != "VOIDED" {
			return order, resolution, ErrPayPalMismatch
		}
		resolution.status = "cancelled"
		return order, resolution, nil
	}

	if evidence.capture == "" && !signedRefund {
		return order, resolution, ErrPayPalMismatch
	}
	resolution, err = verifyPayPalCapture(remote, order, evidence.order, evidence.capture)
	if err != nil {
		return order, resolution, err
	}
	if refundReferenceOnly && resolution.status != "refunded" {
		return order, resolution, ErrPayPalMismatch
	}
	if signedRefund || kind == paypalReversed {
		if resolution.status != "paid" && resolution.status != "refunded" {
			return order, resolution, ErrPayPalMismatch
		}
		resolution.status = "refunded"
	} else if resolution.status != "paid" && resolution.status != "refunded" {
		return order, resolution, ErrUnavailable
	}
	return order, resolution, nil
}
