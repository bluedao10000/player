package agentclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mustTarget(t *testing.T, endpoint string, keys map[Scope]string) Target {
	t.Helper()
	target, err := NewTarget(endpoint, keys)
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func TestOperationRoutesAndCredentials(t *testing.T) {
	for _, tc := range []struct {
		name         string
		op           Operation
		method, path string
		scope        Scope
	}{
		{"media", Media, "POST", "/internal/media", ProducerScope},
		{"usage", Usage, "GET", "/internal/model-usage", UsageScope},
		{"acknowledge", Acknowledge, "POST", "/internal/model-usage/ack", UsageScope},
	} {
		t.Run(tc.name, func(t *testing.T) {
			keys := map[Scope]string{
				ProducerScope: strings.Repeat("p", 32),
				UsageScope:    strings.Repeat("u", 32),
			}
			var payload []byte
			if tc.method == "POST" {
				payload = []byte(`{"fixture":true}`)
			}
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				body, err := io.ReadAll(r.Body)
				if err != nil || r.Method != tc.method || r.URL.RequestURI() != tc.path || string(body) != string(payload) {
					t.Errorf("unexpected %s %s body %q, error %v", r.Method, r.URL, body, err)
				}
				auth := r.Header.Values("Authorization")
				if len(auth) != 0 {
					t.Error("producer request has authorization header")
				}
				if values := r.Header.Values("X-Folio-Agent-Token"); len(values) != 1 || values[0] != keys[tc.scope] {
					t.Error("incorrect scoped headers")
				}
				if (tc.method == "POST") != (r.Header.Get("Content-Type") == "application/json") ||
					r.Header.Get("X-Reader-ID") != "" || r.Header.Get("Cookie") != "" {
					t.Error("incorrect application headers")
				}
				if tc.op == Acknowledge {
					w.WriteHeader(http.StatusNoContent)
				}
			}))
			defer server.Close()
			target := mustTarget(t, server.URL, keys)
			inbound := httptest.NewRequest("POST", "/operator", nil)
			inbound.Header.Set("Authorization", "Bearer operator-only")
			inbound.Header.Set("X-Folio-Agent-Token", "operator-only")
			inbound.Header.Set("Cookie", "session=operator-only")
			inbound.Header.Set("X-Reader-ID", "operator")
			res, err := Do(inbound.Context(), target, tc.op, payload)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			want := http.StatusOK
			if tc.op == Acknowledge {
				want = http.StatusNoContent
			}
			if res.StatusCode != want || calls.Load() != 1 {
				t.Fatalf("status=%d calls=%d", res.StatusCode, calls.Load())
			}
		})
	}
}

func TestEndpointValidation(t *testing.T) {
	for _, raw := range []string{
		"http://secret:local-test-only@agent.invalid", "http://agent.invalid?", "http://agent.invalid?secret=secret",
		"http://agent.invalid#", "http://agent.invalid#secret", "//agent.invalid", "http:agent.invalid",
		"ftp://agent.invalid", "https://", "http://:80", "http://agent.invalid:99999",
		"http://agent.invalid/one/%2e%2e", "http://agent.invalid/one%2ftwo",
		"http://agent.invalid/one/%252f", "http://agent.invalid/one/../two", "http://agent.invalid/one//two",
	} {
		if _, err := NewTarget(raw, nil); !errors.Is(err, ErrEndpoint) || strings.Contains(err.Error(), "secret") {
			t.Errorf("bad endpoint accepted or leaked: %v", err)
		}
	}
	if _, err := NewTarget("https://agent.invalid/relay/", nil); !errors.Is(err, ErrEndpoint) {
		t.Fatalf("strict prefix: %v", err)
	}
	alias := mustTarget(t, "http://AGENT.invalid:080/", nil)
	if !alias.MatchesEndpoint("http://agent.invalid") {
		t.Fatal("default ports and host case must be canonical")
	}
}

func TestRejectRootedEndpoints(t *testing.T) {

	unrooted := mustTarget(t, "https://agent.invalid", nil)
	for _, endpoint := range []string{"https://agent.invalid.", "https://agent.invalid.:443", "https://agent.invalid。"} {
		if _, err := NewTarget(endpoint, nil); !errors.Is(err, ErrEndpoint) {
			t.Errorf("accepted rooted endpoint: %v", err)
		}
		if unrooted.MatchesEndpoint(endpoint) {
			t.Errorf("matched rooted and unrooted endpoints")
		}
	}
}

func TestRedirectsAndDenials(t *testing.T) {
	var destination atomic.Int32
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		destination.Add(1)
	}))
	defer remote.Close()
	key := strings.Repeat("p", 32)
	for _, code := range []int{301, 302, 303, 307, 308, 401, 403} {
		for _, same := range []bool{true, false} {
			t.Run(fmt.Sprintf("%d/same=%v", code, same), func(t *testing.T) {
				var requests atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/destination" {
						destination.Add(1)
						return
					}
					requests.Add(1)
					if r.Header.Get("X-Folio-Agent-Token") != key {
						t.Error("missing original credential")
					}
					location := remote.URL + "/destination"
					if same {
						location = "/destination"
					}
					if code < 400 {
						w.Header().Set("Location", location)
					}
					w.WriteHeader(code)
					_, _ = io.WriteString(w, key)
				}))
				defer server.Close()
				target := mustTarget(t, server.URL, map[Scope]string{ProducerScope: key})
				res, err := Do(t.Context(), target, Media, []byte("{}"))
				if err != nil {
					t.Fatal(err)
				}
				res.Body.Close()
				if res.StatusCode != code || destination.Load() != 0 || requests.Load() != 1 ||
					strings.Contains(HTTPError(Media, code).Error(), key) ||
					strings.Contains(fmt.Sprintf("%+v %#v", target, target), key) {
					t.Fatalf("status=%d, requests=%d, redirects=%d", res.StatusCode, requests.Load(), destination.Load())
				}
			})
		}
	}
}

func TestBoundsAndCancellation(t *testing.T) {
	target := mustTarget(t, "http://agent.invalid", map[Scope]string{UsageScope: strings.Repeat("u", 32)})
	if _, err := Do(t.Context(), target, Media, make([]byte, 4097)); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
	for _, input := range []string{`{}` + strings.Repeat(" ", 16), `{}{}`, `null`, `{`} {
		var out map[string]string
		if err := ReadJSON(strings.NewReader(input), 16, &out); !errors.Is(err, ErrInvalidReply) {
			t.Error("invalid JSON accepted:", err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Do(ctx, target, Usage, nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestKeepAliveAndResponseBodyContext(t *testing.T) {
	const key = "fixture-keep-alive-key-xxxxxxxxxxxxxxxxxxx"
	requests := make(chan string, 2)
	ended := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/model-usage" {
			requests <- r.RemoteAddr
			io.WriteString(w, "{}")
			return
		}
		io.WriteString(w, "{}\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(ended)
	}))
	defer server.Close()
	target := mustTarget(t, server.URL, map[Scope]string{UsageScope: key, ProducerScope: strings.Repeat("p", 32)})
	for range 2 {
		resp, err := Do(t.Context(), target, Usage, nil)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
	}
	if first, second := <-requests, <-requests; first != second {
		t.Fatal("consecutive requests did not reuse the connection")
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	resp, err := Do(ctx, target, Media, []byte("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	first := make([]byte, 3)
	if _, err := io.ReadFull(resp.Body, first); err != nil || string(first) != "{}\n" {
		t.Fatalf("response context ended before the body was read: %v", err)
	}
	cancel()
	if _, err := resp.Body.Read(first); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected canceled body read: %v", err)
	}
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("server did not observe response cancellation")
	}
}
