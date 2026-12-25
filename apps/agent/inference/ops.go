package inference

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"strings"
	"time"

	"folio.local/apps/agent/gateway"
)

const (
	opsPrefix = "/internal/ops/v1/"
	opsText   = "agent/text"
	opsImage  = "agent/image"
)

type opsHandler struct {
	auth                  [32]byte
	route                 gateway.Route
	image                 string
	textSlots, imageSlots chan struct{}
	http                  *http.Client
}

func newOpsHandler(token string, route gateway.Route, image string) *opsHandler {
	return &opsHandler{
		auth: sha256.Sum256([]byte("Bearer " + token)), route: route, image: image,
		textSlots: make(chan struct{}, 4), imageSlots: make(chan struct{}, 1),
		http: &http.Client{
			Transport: &http.Transport{
				DialContext:         (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
				TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
				TLSHandshakeTimeout: 5 * time.Second, IdleConnTimeout: 90 * time.Second,
				MaxResponseHeaderBytes: 64 << 10, DisableCompression: true,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

func (h *opsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	auth := sha256.Sum256([]byte(r.Header.Get("Authorization")))
	if len(r.Header.Values("Authorization")) != 1 || subtle.ConstantTimeCompare(auth[:], h.auth[:]) != 1 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if r.URL.RawPath != "" || r.URL.RawQuery != "" || r.URL.ForceQuery {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	path := strings.TrimPrefix(r.URL.Path, opsPrefix)
	if path == "models" && r.Method == http.MethodGet {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{
			map[string]any{"id": opsText, "tool_call": true, "modalities": map[string][]string{"input": {"text", "image"}, "output": {"text"}}},
			map[string]any{"id": opsImage, "modalities": map[string][]string{"output": {"image"}}},
		}})
		return
	}
	if r.Method != http.MethodPost || path != "responses" && path != "images/generations" && path != "images/edits" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	// R2 direct delivery is a different adapter with presigned uploads and
	// resumable tasks. Never forward a signed URL or silently discard its key.
	for name := range r.Header {
		if strings.HasPrefix(strings.ToLower(name), "x-folio-") || strings.EqualFold(name, "Idempotency-Key") {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	}
	slots, limit, timeout := h.textSlots, int64(12<<20), 4*time.Minute
	if path != "responses" {
		slots, limit, timeout = h.imageSlots, 1<<20, 15*time.Minute
		if path == "images/edits" {
			limit = 90 << 20
		}
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	kind, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var data []byte
	contentType := "application/json"
	switch {
	case path == "responses" && kind == "application/json":
		data, err = opsTextRequest(r.Body, h.route.Model)
	case path == "images/generations" && kind == "application/json":
		data, err = opsGeneration(r.Body, h.image)
	case path == "images/edits" && kind == "multipart/form-data" && params["boundary"] != "":
		data, contentType, err = opsEdit(r.Body, params["boundary"], h.image)
	default:
		err = errBadOpsInput
	}
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	// Build a fresh request so client headers and arbitrary targets cannot
	// cross the private boundary. The three accepted operations are exact.
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.route.Base+"/"+path, bytes.NewReader(data))
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	req.GetBody = nil
	req.Header.Set("Authorization", "Bearer "+h.route.Key)
	req.Header.Set("Content-Type", contentType)
	if path == "responses" {
		req.Header.Set("Accept", "text/event-stream")
	}
	res, err := h.http.Do(req)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		if res.StatusCode == http.StatusTooManyRequests {
			w.WriteHeader(429)
		} else {
			w.WriteHeader(http.StatusBadGateway)
		}
		return
	}
	if path != "responses" {
		writeOpsImage(w, res.Body, h.image)
		return
	}
	if media, _, e := mime.ParseMediaType(res.Header.Get("Content-Type")); e != nil || media != "text/event-stream" {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	// Pi needs the native Responses events, including tool call arguments and
	// continuations. A normalized character delta would lose that information.
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	control := http.NewResponseController(w)
	buf := make([]byte, 32<<10)
	reader := io.LimitReader(res.Body, 32<<20)
	for {
		n, readErr := reader.Read(buf)
		if n > 0 {
			_ = control.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err = w.Write(buf[:n]); err != nil || control.Flush() != nil {
				return
			}
			_ = control.SetWriteDeadline(time.Time{})
		}
		if readErr != nil {
			return
		}
	}
}

var errBadOpsInput = errors.New("invalid Ops model operation")

func decodeOpsJSON(body io.Reader, target any) error {
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || decoder.Decode(new(any)) != io.EOF {
		return errBadOpsInput
	}
	return nil
}
