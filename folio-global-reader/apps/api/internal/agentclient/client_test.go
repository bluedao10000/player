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

func mustTarget(t *testing.T, lane Lane, endpoint, bearer string, keys map[Scope]string) Target {
	t.Helper()
	target, err := NewTarget(lane, endpoint, bearer, keys)
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func TestOperationRoutesAndCredentials(t *testing.T) {
	const id UUID = "01234567-89ab-4cde-8012-0123456789ab"
	for _, tc := range []struct {
		name         string
		lane         Lane
		op           Operation
		args         Args
		method, path string
		scope        Scope
	}{
		{"CN scene", ReaderCN, Scene, Args{}, "POST", "/internal/story/scene", ReaderSceneScope},
		{"Global scene", ReaderGlobal, Scene, Args{}, "POST", "/internal/story/scene", ReaderSceneScope},
		{"workbench", Producer, Workbench, Args{ID: id}, "POST", "/internal/workbench/runs/" + string(id), ProducerScope},
		{"collect", Producer, Research, Args{ID: id, Phase: Collect}, "POST", "/internal/research/" + string(id) + "/collect", ProducerScope},
		{"write", Producer, Research, Args{ID: id, Phase: Write}, "POST", "/internal/research/" + string(id) + "/write", ProducerScope},
		{"media", Producer, Media, Args{}, "POST", "/internal/media", ProducerScope},
		{"configuration", Producer, Configuration, Args{ID: id}, "POST", "/internal/episode-configuration/" + string(id), ProducerScope},
		{"planning", Producer, Planning, Args{ID: id, Revision: 42, Attempt: 1}, "POST", "/internal/editor/" + string(id) + "/42/1/planning", ProducerScope},
		{"status", Producer, Status, Args{}, "GET", "/internal/status", StatusScope},
		{"usage", Producer, Usage, Args{}, "GET", "/internal/model-usage", UsageScope},
		{"acknowledge", Producer, Acknowledge, Args{}, "POST", "/internal/model-usage/ack", UsageScope},
		{"CN usage", ReaderCN, Usage, Args{}, "GET", "/internal/model-usage", UsageScope},
		{"Global status", ReaderGlobal, Status, Args{}, "GET", "/internal/status", StatusScope},
	} {
		t.Run(tc.name, func(t *testing.T) {
			keys := map[Scope]string{
				ReaderSceneScope: strings.Repeat("s", 32) + string(tc.lane),
				ProducerScope:    strings.Repeat("p", 32),
				StatusScope:      strings.Repeat("t", 32),
				UsageScope:       strings.Repeat("u", 32),
			}
			bearer := strings.Repeat("b", 32)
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
				if tc.op == Scene {
					if len(auth) != 1 || auth[0] != "Bearer "+bearer {
						t.Error("scene bearer missing")
					}
				} else if len(auth) != 0 {
					t.Error("non-scene request has authorization header")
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
			target := mustTarget(t, tc.lane, server.URL, bearer, keys)
			inbound := httptest.NewRequest("POST", "/operator", nil)
			inbound.Header.Set("Authorization", "Bearer operator-only")
			inbound.Header.Set("X-Folio-Agent-Token", "operator-only")
			inbound.Header.Set("Cookie", "session=operator-only")
			inbound.Header.Set("X-Reader-ID", "operator")
			res, err := Do(inbound.Context(), target, tc.op, tc.args, payload)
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

func TestLegacyPrefixAndEndpointValidation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/relay/v1/internal/story/scene" || len(r.Header.Values("X-Folio-Agent-Token")) != 0 ||
			r.Header.Get("Authorization") != "Bearer legacy-fixture" {
			t.Error("legacy scene routing or auth changed")
		}
	}))
	defer server.Close()
	target := mustTarget(t, Legacy, server.URL+"/relay/v1/", "legacy-fixture", nil)
	res, err := Do(t.Context(), target, Scene, Args{}, []byte("{}"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	for _, raw := range []string{
		"http://secret:local-test-only@agent.invalid", "http://agent.invalid?", "http://agent.invalid?secret=secret",
		"http://agent.invalid#", "http://agent.invalid#secret", "//agent.invalid", "http:agent.invalid",
		"ftp://agent.invalid", "https://", "http://:80", "http://agent.invalid:99999",
		"http://agent.invalid/one/%2e%2e", "http://agent.invalid/one%2ftwo",
		"http://agent.invalid/one/%252f", "http://agent.invalid/one/../two", "http://agent.invalid/one//two",
	} {
		if _, err := NewTarget(Legacy, raw, "", nil); !errors.Is(err, ErrEndpoint) || strings.Contains(err.Error(), "secret") {
			t.Errorf("bad endpoint accepted or leaked: %v", err)
		}
	}
	if _, err := NewTarget(Producer, server.URL+"/relay/", "", nil); !errors.Is(err, ErrEndpoint) {
		t.Fatalf("strict prefix: %v", err)
	}
	alias := mustTarget(t, Producer, "http://AGENT.invalid:080/", "", nil)
	if !alias.MatchesEndpoint("http://agent.invalid") {
		t.Fatal("default ports and host case must be canonical")
	}
}

func TestRejectRootedEndpoints(t *testing.T) {
	for _, lane := range []Lane{Legacy, ReaderCN, Producer} {
		unrooted := mustTarget(t, lane, "https://agent.invalid", "", nil)
		for _, endpoint := range []string{"https://agent.invalid.", "https://agent.invalid.:443", "https://agent.invalid。"} {
			if _, err := NewTarget(lane, endpoint, "", nil); !errors.Is(err, ErrEndpoint) {
				t.Errorf("%s accepted rooted endpoint: %v", lane, err)
			}
			if unrooted.MatchesEndpoint(endpoint) {
				t.Errorf("%s matched rooted and unrooted endpoints", lane)
			}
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
				target := mustTarget(t, Producer, server.URL, "", map[Scope]string{ProducerScope: key})
				res, err := Do(t.Context(), target, Media, Args{}, []byte("{}"))
				if err != nil {
					t.Fatal(err)
				}
				res.Body.Close()
				if res.StatusCode != code || destination.Load() != 0 || requests.Load() != 1 ||
					strings.Contains(HTTPError(target, Media, code).Error(), key) ||
					strings.Contains(fmt.Sprintf("%+v %#v", target, target), key) {
					t.Fatalf("status=%d, requests=%d, redirects=%d", res.StatusCode, requests.Load(), destination.Load())
				}
			})
		}
	}
}

func TestBoundsAndCancellation(t *testing.T) {
	target := mustTarget(t, Legacy, "http://agent.invalid", "", nil)
	if _, err := Do(t.Context(), target, Media, Args{}, make([]byte, 4097)); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
	if _, err := Do(t.Context(), target, Planning, Args{ID: "../agent"}, []byte("{}")); err == nil {
		t.Fatal("invalid ID accepted")
	}
	if _, err := Do(t.Context(), target, Research, Args{ID: "01234567-89ab-4cde-8012-0123456789ab", Phase: "../write"}, []byte("{}")); err == nil {
		t.Fatal("invalid phase accepted")
	}
	for _, input := range []string{`{}` + strings.Repeat(" ", 16), `{}{}`, `null`, `{`} {
		var out map[string]string
		if err := ReadJSON(strings.NewReader(input), 16, &out); !errors.Is(err, ErrInvalidReply) {
			t.Error("invalid JSON accepted:", err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Do(ctx, target, Status, Args{}, nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestKeepAliveAndResponseBodyContext(t *testing.T) {
	const key = "fixture-keep-alive-key-xxxxxxxxxxxxxxxxxxx"
	requests := make(chan string, 2)
	ended := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/status" {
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
	target := mustTarget(t, Producer, server.URL, "", map[Scope]string{StatusScope: key, ProducerScope: strings.Repeat("p", 32)})
	for range 2 {
		resp, err := Do(t.Context(), target, Status, Args{}, nil)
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
	resp, err := Do(ctx, target, Workbench, Args{ID: "12345678-1234-4123-8765-123456789abc"}, []byte("{}"))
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
