// Package inference exposes only the fixed, authenticated inference operations.
// The caller never supplies a provider URL, credentials or model.
package inference

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"folio.local/apps/agent/aiprovider"
	"folio.local/apps/agent/gateway"
	"folio.local/apps/agent/modelusage"
)

type handler struct {
	provider aiprovider.Client
	auth     [32]byte
	revision string
	slots    chan struct{}
	ops      *opsHandler
}

func New() (http.Handler, error) {
	if !gateway.MagpieOnly() {
		return nil, errors.New("inference requires CONTENT_AI_MODE=magpie-only")
	}
	provider, err := aiprovider.CompanionConfig()
	if err != nil {
		return nil, err
	}
	token, revision, err := gateway.InferenceCredentials()
	if err != nil {
		return nil, err
	}
	h := newHandler(provider, token, revision)
	opsToken, image, err := gateway.OpsCredentials()
	if err != nil {
		return nil, err
	}
	if opsToken != "" {
		route, err := gateway.Magpie()
		if err != nil {
			return nil, err
		}
		h.ops = newOpsHandler(opsToken, route, image)
	}
	return h, nil
}

func newHandler(provider aiprovider.Client, token, revision string) *handler {
	return &handler{provider: provider, auth: sha256.Sum256([]byte("Bearer " + token)), revision: revision, slots: make(chan struct{}, 16)}
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.ops != nil && strings.HasPrefix(r.URL.Path, opsPrefix) {
		h.ops.ServeHTTP(w, r)
		return
	}
	if r.Method == http.MethodGet && r.URL.Path == "/healthz" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost || r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.RawPath != "" ||
		r.URL.Path != gateway.StreamPath && r.URL.Path != gateway.MatchPath {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	auth := sha256.Sum256([]byte(r.Header.Get("Authorization")))
	if len(r.Header.Values("Authorization")) != 1 || subtle.ConstantTimeCompare(auth[:], h.auth[:]) != 1 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || kind != "application/json" {
		w.WriteHeader(http.StatusUnsupportedMediaType)
		return
	}
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	default:
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	var in gateway.InferenceInput
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, gateway.MaxInferenceBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&in) != nil || decoder.Decode(new(any)) != io.EOF || strings.TrimSpace(in.Input) == "" || strings.TrimSpace(in.Instructions) == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if in.Revision != h.revision {
		w.WriteHeader(http.StatusConflict)
		return
	}

	// Synchronous writes propagate backpressure. Stop upstream on a blocked
	// consumer, failed flush or cancellation instead of queueing paid output.
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Minute)
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	control := http.NewResponseController(w)
	send := func(frame gateway.InferenceEvent) error {
		data, err := json.Marshal(frame)
		if err != nil {
			return err
		}
		if err = control.SetWriteDeadline(time.Now().Add(10 * time.Second)); err != nil && !errors.Is(err, http.ErrNotSupported) {
			return err
		}
		defer control.SetWriteDeadline(time.Time{})
		if _, err = fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
			return err
		}
		return control.Flush()
	}
	provider := h.provider
	receipt := gateway.Receipt{Outcome: "unknown", Resolved: provider.Model}
	provider.Record = func(_ context.Context, e modelusage.Event) error {
		if e.Finished != nil {
			receipt.Status, receipt.Request, receipt.Response, receipt.Usage, receipt.Outcome = e.Status, e.Request, e.Response, e.Usage, e.Outcome
			if e.Resolved != "" {
				receipt.Resolved = e.Resolved
			}
		}
		return nil
	}
	final := gateway.InferenceEvent{Receipt: &receipt}
	if r.URL.Path == gateway.MatchPath {
		final.Content, err = match(ctx, provider, in)
	} else {
		err = provider.StreamOffline(ctx, in.Instructions, in.Input, func(text string) error {
			return send(gateway.InferenceEvent{Delta: text})
		})
	}
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		if receipt.Outcome == "ok" {
			receipt.Outcome = "provider_error"
		}
		final.Code = "model_busy"
		var streamErr *aiprovider.StreamError
		if errors.As(err, &streamErr) {
			final.Code = streamErr.Code
		}
	}
	_ = send(final)
}

func match(ctx context.Context, provider aiprovider.Client, in gateway.InferenceInput) (string, error) {
	request := map[string]any{"model": provider.Model,
		"messages":        []map[string]string{{"role": "system", "content": in.Instructions}, {"role": "user", "content": in.Input}},
		"response_format": map[string]string{"type": "json_object"}}
	var reply struct {
		Choices []struct{ Message struct{ Content string } }
	}
	if err := provider.Post(ctx, "/chat/completions", request, &reply, 64000); err != nil {
		return "", err
	}
	if len(reply.Choices) != 1 || reply.Choices[0].Message.Content == "" {
		return "", errors.New("invalid match reply")
	}
	return reply.Choices[0].Message.Content, nil
}
