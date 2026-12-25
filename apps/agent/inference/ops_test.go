package inference

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"sync/atomic"
	"testing"

	"folio.local/apps/agent/gateway"
)

const opsToken = "ops-independent-private-fixture-credential"
const opsTextBody = `{"model":"agent/text","stream":true,"store":false,"input":[{"role":"developer","content":"sys"},{"role":"user","content":[{"type":"input_text","text":"question"}]},{"type":"function_call","name":"manage_packs","call_id":"c","arguments":"{}"},{"type":"function_call_output","call_id":"c","output":"ok"}],"reasoning":{"effort":"medium","summary":"auto"},"include":["reasoning.encrypted_content"],"tools":[{"type":"function","name":"manage_packs","parameters":{"type":"object"},"strict":false}],"max_output_tokens":128000}`
const opsImageBody = `{"model":"agent/image","prompt":"poster","size":"1536x2048","quality":"high","output_format":"png","response_format":"b64_json","n":1}`

func opsFixture(t *testing.T, upstream http.HandlerFunc) http.Handler {
	t.Helper()
	t.Setenv("FOLIO_AGENT_TOKEN", fixtureToken)
	t.Setenv("FOLIO_AGENT_REVISION", "r1")
	t.Setenv("FOLIO_AGENT_OPS_TOKEN", opsToken)
	t.Setenv("CONTENT_AI_MODE", "magpie-only")
	t.Setenv("MAGPIE_BASE_URL", "https://gateway.example/v1")
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/text")
	t.Setenv("MAGPIE_API_KEY", "upstream-fixture")
	t.Setenv("MAGPIE_IMAGE_MODEL", "codex/gpt-image-2")
	h, err := New()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(upstream)
	t.Cleanup(server.Close)
	ops := h.(*handler).ops
	ops.route.Base = server.URL + "/v1"
	ops.http.Transport = server.Client().Transport
	return h
}

func opsCall(h http.Handler, path, token, contentType string, body io.Reader) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, path, body)
	if path == opsPrefix+"models" {
		r.Method = http.MethodGet
	}
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestOpsIsolationAndInputPolicy(t *testing.T) {
	h := opsFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected paid request"); w.WriteHeader(500) })
	for _, tc := range []struct {
		path, token, body string
		status            int
	}{
		{gateway.StreamPath, opsToken, opsTextBody, 401},
		{opsPrefix + "responses", fixtureToken, opsTextBody, 401},
		{opsPrefix + "models", opsToken, "", 200},
		{opsPrefix + "chat/completions", opsToken, opsTextBody, 404},
		{opsPrefix + "responses?url=untrusted", opsToken, opsTextBody, 400},
		{opsPrefix + "responses", opsToken, strings.Replace(opsTextBody, "agent/text", "some/other", 1), 400},
		{opsPrefix + "responses", opsToken, strings.Replace(opsTextBody, `"stream":true`, `"stream":false`, 1), 400},
		{opsPrefix + "responses", opsToken, strings.Replace(opsTextBody, `"function"`, `"mcp"`, 1), 400},
		{opsPrefix + "responses", opsToken, strings.Replace(opsTextBody, `"input_text","text":"question"`, `"input_image","image_url":"http://169.254.169.254/"`, 1), 400},
		{opsPrefix + "responses", opsToken, strings.Replace(opsTextBody, "manage_packs", "untrusted_tool", 1), 400},
		{opsPrefix + "responses", opsToken, `{"provider_url":"http://127.0.0.1",` + opsTextBody[1:], 400},
		{opsPrefix + "images/generations", opsToken, strings.Replace(opsImageBody, `"n":1`, `"n":2`, 1), 400},
		{opsPrefix + "images/generations", opsToken, strings.Replace(opsImageBody, "agent/image", "agent/text", 1), 400},
		{opsPrefix + "images/generations", opsToken, strings.Repeat(" ", 1<<20) + opsImageBody, 400},
	} {
		w := opsCall(h, tc.path, tc.token, "application/json", strings.NewReader(tc.body))
		if w.Code != tc.status {
			t.Errorf("%s expected %d, got %d", tc.path, tc.status, w.Code)
		}
	}
	r := httptest.NewRequest(http.MethodPost, opsPrefix+"images/generations", strings.NewReader(opsImageBody))
	r.Header.Set("Authorization", "Bearer "+opsToken)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Folio-Upload-Url", "https://example.test/secret")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 400 {
		t.Fatalf("R2 direct request: %d", w.Code)
	}
	h.(*handler).ops.imageSlots <- struct{}{}
	if w := opsCall(h, opsPrefix+"images/generations", opsToken, "application/json", strings.NewReader(opsImageBody)); w.Code != 429 {
		t.Fatal("image concurrency exceeded")
	}
	t.Setenv("FOLIO_AGENT_OPS_TOKEN", fixtureToken)
	if _, err := New(); err == nil {
		t.Fatal("reused Reader credential accepted")
	}
	t.Setenv("FOLIO_AGENT_OPS_TOKEN", "")
	isolated, err := New()
	if err != nil || isolated.(*handler).ops != nil {
		t.Fatal("unexpected Ops service")
	}
}

func imageForm(t *testing.T, image []byte, n int) (io.Reader, string) {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	var fields map[string]any
	if err := json.Unmarshal([]byte(opsImageBody), &fields); err != nil {
		t.Fatal(err)
	}
	for k, v := range fields {
		if err := writer.WriteField(k, fmt.Sprint(v)); err != nil {
			t.Fatal(err)
		}
	}
	field := "image"
	if n > 1 {
		field = "image[]"
	}
	for i := 0; i < n; i++ {
		p, err := writer.CreatePart(textproto.MIMEHeader{"Content-Disposition": {`form-data; name="` + field + `"; filename="reference.png"`}, "Content-Type": {"image/png"}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = p.Write(image); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return &body, writer.FormDataContentType()
}

func TestOpsPiAndImageWire(t *testing.T) {
	var fixture bytes.Buffer
	if err := png.Encode(&fixture, image.NewRGBA(image.Rect(0, 0, 3, 4))); err != nil {
		t.Fatal(err)
	}
	b64 := base64.StdEncoding.EncodeToString(fixture.Bytes())
	var calls atomic.Int32
	const events = "data: {\"type\":\"response.function_call_arguments.delta\",\"delta\":\"{}\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"total_tokens\":31}}}\n\ndata: [DONE]\n\n"
	h := opsFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer upstream-fixture" {
			t.Error("credential mismatch")
		}
		switch r.URL.Path {
		case "/v1/responses":
			var p piRequest
			if json.NewDecoder(r.Body).Decode(&p) != nil || p.Model != "codex/text" || len(p.Tools) != 1 || p.MaxTokens != 8192 || len(p.Input) != 4 {
				t.Error("invalid Pi request")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, events)
			return
		case "/v1/images/generations":
			var p imageRequest
			if json.NewDecoder(r.Body).Decode(&p) != nil || p.Model != "codex/gpt-image-2" || p.Prompt != "poster" {
				t.Error("generation payload mismatch")
			}
		case "/v1/images/edits":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
				return
			}
			files := r.MultipartForm.File
			if r.FormValue("model") != "codex/gpt-image-2" || len(files["image"]) != 1 && len(files["image[]"]) != 4 {
				t.Error("edit payload mismatch")
			}
		default:
			t.Error("wrong target")
		}
		fmt.Fprintf(w, `{"model":"codex/gpt-image-2","data":[{"b64_json":%q}]}`, b64)
	})
	w := opsCall(h, opsPrefix+"responses", opsToken, "application/json", strings.NewReader(opsTextBody))
	if w.Code != 200 || w.Body.String() != events {
		t.Fatalf("Pi native events changed: %d", w.Code)
	}
	for _, n := range []int{0, 1, 4, 5} {
		path, contentType := "images/generations", "application/json"
		var body io.Reader = strings.NewReader(opsImageBody)
		if n > 0 {
			path = "images/edits"
			body, contentType = imageForm(t, fixture.Bytes(), n)
		}
		w := opsCall(h, opsPrefix+path, opsToken, contentType, body)
		if n > 4 {
			if w.Code != 400 {
				t.Fatal("too many references accepted")
			}
		} else if w.Code != 200 || !strings.Contains(w.Body.String(), b64) || !strings.Contains(w.Body.String(), opsImage) {
			t.Fatalf("invalid image response n=%d status=%d", n, w.Code)
		}
	}
	if calls.Load() != 4 {
		t.Errorf("calls=%d", calls.Load())
	}
}

func TestOpsRedirectIsNotFollowed(t *testing.T) {
	var calls atomic.Int32
	h := opsFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/responses" {
			t.Error("followed redirect")
			return
		}
		http.Redirect(w, r, "/other", 307)
	})
	w := opsCall(h, opsPrefix+"responses", opsToken, "application/json", strings.NewReader(opsTextBody))
	if calls.Load() != 1 || w.Code != 502 {
		t.Fatal("unexpected retry or status")
	}
}
