package aiprovider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"folio.local/apps/api/internal/service/modelusage"
)

// Use the same net/http exchange over an in-memory connection when the test
// environment forbids binding loopback sockets.
func testStreamServer(t *testing.T, handler http.HandlerFunc) (*httptest.Server, *http.Client) {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	client := *streamHTTP
	if errors.Is(err, os.ErrPermission) {
		pipes := &streamPipeListener{closed: make(chan struct{}), incoming: make(chan net.Conn)}
		l = pipes
		transport := streamHTTP.Transport.(*http.Transport).Clone()
		transport.DialContext = pipes.dial
		client.Transport = transport
		t.Cleanup(transport.CloseIdleConnections)
	} else if err != nil {
		t.Fatal(err)
	}
	server := &httptest.Server{Listener: l, Config: &http.Server{Handler: handler}}
	server.Start()
	t.Cleanup(server.Close)
	return server, &client
}

type streamPipeListener struct {
	closed   chan struct{}
	incoming chan net.Conn
	close    sync.Once
}

func (l *streamPipeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.incoming:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *streamPipeListener) Addr() net.Addr {
	return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 1}
}
func (l *streamPipeListener) Close() error {
	l.close.Do(func() { close(l.closed) })
	return nil
}

func (l *streamPipeListener) dial(ctx context.Context, _, _ string) (net.Conn, error) {
	client, server := net.Pipe()
	select {
	case l.incoming <- server:
		return client, nil
	case <-ctx.Done():
	case <-l.closed:
	}
	client.Close()
	server.Close()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return nil, net.ErrClosed
}

func streamFixture(t *testing.T, endpoint, protocol, effort, temperature string) Client {
	t.Helper()
	const prefix = "STREAM_FIXTURE"
	t.Setenv(prefix+"_BASE_URL", endpoint+"/v1")
	t.Setenv(prefix+"_MODEL", "fixture-model")
	t.Setenv(prefix+"_ACCOUNT", "fixture-account")
	t.Setenv(prefix+"_API_KEY", "fixture-key")
	t.Setenv(prefix+"_API", protocol)
	t.Setenv(prefix+"_REASONING_EFFORT", effort)
	t.Setenv(prefix+"_TEMPERATURE", temperature)
	client, err := StreamConfig(prefix)
	if err != nil {
		t.Fatal(err)
	}
	client.Purpose, client.Subject = "content", "fixture-run/1"
	return client
}

func requireStreamCode(t *testing.T, err error, code string) {
	t.Helper()
	var failure *StreamError
	if !errors.As(err, &failure) || failure.Code != code {
		t.Fatalf("error = %v, want %s", err, code)
	}
}

func TestStreamPrivateHTTPPolicy(t *testing.T) {
	const prefix = "PRIVATE_HTTP_FIXTURE"
	t.Setenv(prefix+"_MODEL", "fixture")
	v4 := func(a, b, c, d byte) string { return "http://" + netip.AddrFrom4([4]byte{a, b, c, d}).String() + "/v1" }
	v6 := func(ip [16]byte) string { return "http://[" + netip.AddrFrom16(ip).String() + "]/v1" }
	privateV4 := v4(10, 0, 0, 5)
	for _, test := range []struct {
		base string
		want bool
	}{
		{"https://model.example/v1", true}, {"http://localhost:4311/v1", true}, {"http://127.0.0.1/v1", true}, {"http://[::1]/v1", true},
		{privateV4, true}, {v4(172, 16, 0, 5), true}, {v4(192, 168, 0, 5), true},
		{v4(169, 254, 0, 5), true}, {v4(169, 254, 169, 254), false}, {v4(100, 64, 0, 5), true}, {v6([16]byte{0xfd, 15: 5}), true},
		{v4(203, 0, 113, 5), false}, {v4(172, 32, 0, 5), false}, {v4(100, 128, 0, 5), false},
		{"http://[2001:db8::5]/v1", false}, {"http://model.example/v1", false}, {strings.Replace(privateV4, "/v1", ".model.example/v1", 1), false},
		{v6([16]byte{10: 0xff, 11: 0xff, 12: 10, 15: 5}), false}, {strings.Replace(v6([16]byte{0xfd, 15: 5}), "]", "%25zone]", 1), false},
		{strings.Replace(privateV4, "http://", "http://user@", 1), false},
	} {
		t.Run(test.base, func(t *testing.T) {
			t.Setenv(prefix+"_BASE_URL", test.base)
			t.Setenv(prefix+"_ALLOW_PRIVATE_HTTP", "1")
			_, err := StreamConfig(prefix)
			if test.want && err != nil {
				t.Fatal(err)
			}
			if !test.want {
				requireStreamCode(t, err, "executor_unavailable")
			}
		})
	}
	t.Setenv(prefix+"_BASE_URL", privateV4)
	for _, flag := range []string{"", "0", "true"} {
		t.Setenv(prefix+"_ALLOW_PRIVATE_HTTP", flag)
		_, err := StreamConfig(prefix)
		requireStreamCode(t, err, "executor_unavailable")
	}
	t.Setenv(prefix+"_ALLOW_PRIVATE_HTTP", "1")
	_, err := Config(prefix)
	if err == nil {
		t.Fatal("Post config accepted a private HTTP endpoint")
	}
	streamClient, err := StreamConfig(prefix)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []Client{{Base: privateV4, Model: "fixture"}, streamClient} {
		c.Record = func(context.Context, modelusage.Event) error {
			t.Fatal("Post recorded a dispatch to a private HTTP endpoint")
			return nil
		}
		if err := c.Post(context.Background(), "/example", nil, nil, 1024); err == nil {
			t.Fatal("Post accepted a private HTTP endpoint")
		}
	}
}

func TestStreamPartiallyConfigured(t *testing.T) {
	const prefix = "PARTIAL_STREAM_FIXTURE"
	t.Setenv(prefix+"_BASE_URL", "  ")
	t.Setenv(prefix+"_MODEL", "  ")
	if _, err := StreamConfig(prefix); !errors.Is(err, ErrStreamNotConfigured) {
		t.Fatalf("empty configuration: %v", err)
	}
	t.Setenv(prefix+"_BASE_URL", " https://model.example/v1/ ")
	_, err := StreamConfig(prefix)
	requireStreamCode(t, err, "executor_unavailable")
	t.Setenv(prefix+"_BASE_URL", "")
	t.Setenv(prefix+"_MODEL", "fixture")
	_, err = StreamConfig(prefix)
	requireStreamCode(t, err, "executor_unavailable")
}

func TestStreamConfigParameters(t *testing.T) {
	const prefix = "PARAMETERS_FIXTURE"
	t.Setenv(prefix+"_BASE_URL", "https://model.example/v1")
	t.Setenv(prefix+"_MODEL", "fixture")
	for _, test := range []struct{ input, want string }{
		{"", ""}, {"default", ""}, {"none", "none"}, {"minimal", "minimal"}, {"low", "low"}, {"medium", "medium"}, {"high", "high"},
	} {
		t.Run(test.input, func(t *testing.T) {
			t.Setenv(prefix+"_REASONING_EFFORT", test.input)
			c, err := StreamConfig(prefix)
			if err != nil || c.stream.effort != test.want {
				t.Fatalf("configuration = %+v, error = %v", c.stream, err)
			}
		})
	}
	if c, err := StreamConfig(prefix); err != nil || c.stream.protocol != "responses" || c.stream.effort != "low" || c.stream.temperature != nil {
		t.Fatalf("default configuration = %+v, error = %v", c.stream, err)
	}
	for _, bad := range []string{"NaN", "-0.1", "2.01", "warm"} {
		t.Setenv(prefix+"_TEMPERATURE", bad)
		_, err := StreamConfig(prefix)
		requireStreamCode(t, err, "executor_unavailable")
	}
}

func TestStreamWireProtocols(t *testing.T) {
	for _, test := range []struct {
		protocol, path, frames, usage string
	}{
		{"responses", "/v1/responses", "event: response.output_text.delta\r\ndata: {\r\ndata: \"type\":\"response.output_text.delta\",\"delta\":\"一\"}\r\n\r\n" +
			"data: {\"type\":\"response.output_text.delta\",\"delta\":\"二\"}\n\nevent: response.completed\ndata: {\"response\":{\"id\":\"msg-fixture\",\"model\":\"resolved\",\"status\":\"completed\",\"usage\":{\"input_tokens\":7,\"output_tokens\":2}}}\n\n", "input_tokens"},
		{"chat_completions", "/v1/chat/completions", "data: {\"id\":\"msg-fixture\",\"model\":\"resolved\",\"choices\":[{\"index\":1,\"delta\":{\"content\":\"ignored\"}},{\"index\":0,\"delta\":{\"content\":\"一\"}}]}\n\n" +
			"data: {\"choices\":[{\"index\":1,\"finish_reason\":\"length\"},{\"index\":0,\"delta\":{\"content\":\"二\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":2}}\n\ndata: [DONE]\n\n", "prompt_tokens"},
	} {
		t.Run(test.protocol, func(t *testing.T) {
			first := make(chan struct{})
			server, httpClient := testStreamServer(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != test.path || r.Header.Get("Authorization") != "Bearer fixture-key" || r.Header.Get("Accept") != "text/event-stream" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL)
				}
				var req map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
				}
				if string(req["stream"]) != "true" || string(req["model"]) != `"fixture-model"` || string(req["temperature"]) != "0" {
					t.Errorf("common request payload: %s", req)
				}
				if test.protocol == "responses" {
					if string(req["reasoning"]) != `{"effort":"medium"}` || len(req["messages"]) != 0 || len(req["input"]) == 0 {
						t.Errorf("responses payload: %s", req)
					}
				} else if len(req["reasoning"]) != 0 || len(req["reasoning_effort"]) != 0 || len(req["messages"]) == 0 || string(req["stream_options"]) != `{"include_usage":true}` {
					t.Errorf("chat payload: %s", req)
				}
				w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
				w.Header().Set("X-Request-ID", "req-fixture")
				end := strings.Index(test.frames, "\n\n") + 2
				if test.protocol == "responses" {
					end = strings.Index(test.frames, "\r\n\r\n") + 4
				}
				fmt.Fprint(w, "\xef\xbb\xbf", test.frames[:end])
				w.(http.Flusher).Flush()
				select {
				case <-first:
					fmt.Fprint(w, test.frames[end:])
				case <-r.Context().Done():
				}
			})
			c := streamFixture(t, server.URL, test.protocol, "medium", "0")
			var events []modelusage.Event
			c.Record = func(_ context.Context, event modelusage.Event) error {
				events = append(events, event)
				return nil
			}
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			var deltas []string
			if err := c.streamWithClient(ctx, httpClient, "rule", "question", func(s string) error {
				deltas = append(deltas, s)
				if len(deltas) == 1 {
					close(first)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if strings.Join(deltas, "") != "一二" || len(deltas) != 2 {
				t.Fatalf("deltas = %q", deltas)
			}
			if len(events) != 2 || events[0].Outcome != "started" || events[0].Finished != nil || events[0].ID != events[1].ID {
				t.Fatalf("dispatch events = %+v", events)
			}
			end := events[1]
			if end.Outcome != "ok" || end.Status != 200 || end.Request != "req-fixture" || end.Response != "msg-fixture" ||
				end.Resolved != "resolved" || end.Finished == nil || !strings.Contains(string(end.Usage), test.usage) ||
				end.Account != "fixture-account" || end.TextParameters == nil || *end.TextParameters.Temperature != 0 {
				t.Fatalf("terminal receipt = %+v, usage = %s", end, end.Usage)
			}
		})
	}
}

func TestStreamReceiptKeepsUsageWhenLaterUsageIsNull(t *testing.T) {
	usage := json.RawMessage(`{"input_tokens":7}`)
	event := modelusage.Event{Usage: usage}
	streamReceipt{Usage: json.RawMessage(" \tnull\n")}.record(&event)
	if string(event.Usage) != string(usage) {
		t.Fatalf("usage = %s, want %s", event.Usage, usage)
	}
}

func TestStreamRedirectAndFailures(t *testing.T) {
	for _, test := range []struct {
		name, protocol, frames, code string
		status                       int
	}{
		{"redirect", "responses", "", "executor_unavailable", 302},
		{"bad-request", "responses", "", "executor_unavailable", 400},
		{"unauthorized", "responses", "", "executor_unavailable", 401},
		{"request-timeout", "responses", "", "upstream_timeout", 408},
		{"gateway-timeout", "responses", "", "upstream_timeout", 504},
		{"busy", "responses", "", "model_busy", 429},
		{"unavailable", "responses", "", "model_busy", 503},
		{"overloaded", "responses", "", "model_busy", 529},
		{"malformed", "responses", "data: {broken}\n\n", "invalid_model_stream", 200},
		{"truncated", "responses", "data: {\"type\":\"response.output_text.delta\",\"delta\":\"prefix\"}\n\ndata: [DONE]\n\n", "invalid_model_stream", 200},
		{"empty", "responses", "data: {\"type\":\"response.completed\"}\n\n", "invalid_model_stream", 200},
		{"upstream-failed", "responses", "data: {\"type\":\"response.failed\",\"response\":{\"id\":\"failed-fixture\",\"error\":{\"code\":\"server_error\"}}}\n\n", "model_busy", 200},
		{"upstream-error", "responses", "event: error\ndata: {\"code\":\"timeout\"}\n\n", "upstream_timeout", 200},
		{"incomplete", "responses", "data: {\"type\":\"response.incomplete\"}\n\n", "invalid_model_stream", 200},
		{"event-limit", "responses", "data: " + strings.Repeat("A", maxEventBytes) + "\n\n", "invalid_model_stream", 200},
		{"text-limit", "responses", "data: {\"type\":\"response.output_text.delta\",\"delta\":\"" + strings.Repeat("A", maxTextBytes+1) + "\"}\n\n", "invalid_model_stream", 200},
		{"chat-truncated", "chat_completions", "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n", "invalid_model_stream", 200},
		{"chat-truncated-done", "chat_completions", "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"partial\"}},{\"index\":1,\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", "invalid_model_stream", 200},
		{"chat-length", "chat_completions", "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n", "invalid_model_stream", 200},
	} {
		t.Run(test.name, func(t *testing.T) {
			server, httpClient := testStreamServer(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/redirected" {
					t.Error("provider redirect was followed")
				}
				if test.status == 302 {
					w.Header().Set("Location", "/redirected")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				w.WriteHeader(test.status)
				fmt.Fprint(w, test.frames)
			})
			c := streamFixture(t, server.URL, test.protocol, "default", "")
			var terminal modelusage.Event
			c.Record = func(_ context.Context, event modelusage.Event) error {
				terminal = event
				return nil
			}
			requireStreamCode(t, c.streamWithClient(context.Background(), httpClient, "rule", "question", func(string) error { return nil }), test.code)
			want := "unknown"
			switch {
			case test.status != 200:
				want = "http_error"
			case test.name == "upstream-failed" || test.name == "upstream-error":
				want = "provider_error"
			}
			if terminal.Outcome != want || terminal.Status != test.status || terminal.Finished == nil || terminal.TextParameters != nil {
				t.Fatalf("terminal receipt = %+v", terminal)
			}
		})
	}
}

func TestStreamClosesOnCancellationAndTimeout(t *testing.T) {
	for _, test := range []string{"cancel", "deadline"} {
		t.Run(test, func(t *testing.T) {
			closed := make(chan struct{})
			server, httpClient := testStreamServer(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"prefix\"}\n\n")
				w.(http.Flusher).Flush()
				<-r.Context().Done()
				close(closed)
			})
			c := streamFixture(t, server.URL, "responses", "", "")
			var terminal modelusage.Event
			c.Record = func(_ context.Context, event modelusage.Event) error {
				terminal = event
				return nil
			}
			timeout := 3 * time.Second
			if test == "deadline" {
				timeout = 300 * time.Millisecond
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			gotDelta := false
			err := c.streamWithClient(ctx, httpClient, "rule", "question", func(s string) error {
				gotDelta = s == "prefix"
				if test == "cancel" {
					cancel()
				}
				return nil
			})
			if test == "cancel" {
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancelled stream = %v, receipt = %+v", err, terminal)
				}
			} else {
				requireStreamCode(t, err, "upstream_timeout")
			}
			if terminal.Outcome != "unknown" || terminal.Finished == nil {
				t.Fatalf("interrupted stream receipt = %+v", terminal)
			}
			if !gotDelta {
				t.Fatal("did not receive the first delta")
			}
			select {
			case <-closed:
			case <-time.After(time.Second):
				t.Fatal("upstream request stayed open")
			}
		})
	}
}
