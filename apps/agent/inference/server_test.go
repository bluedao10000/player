package inference

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio.local/apps/agent/aiprovider"
	"folio.local/apps/agent/gateway"
	"folio.local/apps/agent/modelusage"
)

const fixtureToken = "agent-token-independent-private-fixture"
const fixtureRevision = "route-v1"

func setup(t *testing.T, upstream http.HandlerFunc) (*handler, string) {
	t.Helper()
	server := httptest.NewServer(upstream)
	t.Cleanup(server.Close)
	t.Setenv("CONTENT_AI_MODE", "magpie")
	t.Setenv("MAGPIE_BASE_URL", server.URL+"/v1")
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/fixture")
	t.Setenv("MAGPIE_API_KEY", "upstream-fixture")
	if _, err := New(); err == nil {
		t.Fatal("the service must reject local compatibility mode")
	}
	provider, err := aiprovider.CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(provider, fixtureToken, fixtureRevision)
	agent := httptest.NewServer(handler)
	t.Cleanup(agent.Close)
	t.Setenv("CONTENT_AI_MODE", "agent")
	t.Setenv("FOLIO_AGENT_URL", agent.URL)
	t.Setenv("FOLIO_AGENT_TOKEN", fixtureToken)
	t.Setenv("FOLIO_AGENT_REVISION", fixtureRevision)
	t.Setenv("MAGPIE_API_KEY", "")
	t.Setenv("OPENAI_API_KEY", "never-used")
	t.Setenv("EXPLORATION_MODEL_BASE_URL", "https://api.openai.com/v1")
	return handler, agent.URL
}

func TestAgentTextAndMatch(t *testing.T) {
	var calls atomic.Int32
	setup(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var payload struct {
			Model          string
			Stream         bool
			Messages       []struct{ Role, Content string }
			ResponseFormat map[string]string `json:"response_format"`
			StreamOptions  map[string]bool   `json:"stream_options"`
		}
		if r.Method != "POST" || r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer upstream-fixture" || json.NewDecoder(r.Body).Decode(&payload) != nil ||
			payload.Model != "codex/fixture" || len(payload.Messages) != 2 || payload.Messages[0].Role != "system" || payload.Messages[1].Content != "question" {
			t.Error("unexpected model request")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("X-Request-ID", "upstream-call")
		if payload.Stream {
			if !payload.StreamOptions["include_usage"] {
				t.Error("missing usage option")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"id\":\"response\",\"model\":\"actual\",\"choices\":[{\"delta\":{\"content\":\"你\"}}]}\n\n")
			w.(http.Flusher).Flush()
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"usage\":{\"total_tokens\":31}}\n\ndata: [DONE]\n\n")
		} else {
			if payload.ResponseFormat["type"] != "json_object" {
				t.Error("missing JSON mode")
			}
			fmt.Fprint(w, `{"id":"response","model":"actual","choices":[{"message":{"content":"yes"}}],"usage":{"total_tokens":31}}`)
		}
	})
	for _, op := range []string{"chat", "preview", "offline", "match"} {
		t.Run(op, func(t *testing.T) {
			var c aiprovider.Client
			var err error
			switch op {
			case "preview":
				c, err = aiprovider.StreamConfig("EDITOR_ROLEPLAY_MODEL")
			case "match":
				c, err = aiprovider.Config("MATCH_AI")
			default:
				c, err = aiprovider.CompanionConfig()
			}
			if err != nil {
				t.Fatal(err)
			}
			// No exported configuration mutator can redirect a credential or select an upstream.
			c.Model = "spoofed"
			c.Base = "https://invalid.example"
			c.Purpose, c.Subject = "content", "not-part-of-the-prompt"
			var events []modelusage.Event
			c.Record = func(_ context.Context, e modelusage.Event) error { events = append(events, e); return nil }
			if op == "match" {
				req := map[string]any{"model": "untrusted", "messages": []map[string]string{{"role": "system", "content": "instructions"}, {"role": "user", "content": "question"}}}
				var reply struct {
					Choices []struct{ Message struct{ Content string } }
				}
				if err = c.Post(context.Background(), "/chat/completions", req, &reply, 64000); err != nil || len(reply.Choices) != 1 || reply.Choices[0].Message.Content != "yes" {
					t.Fatalf("match: %v", err)
				}
			} else {
				stream := c.Stream
				if op == "offline" {
					stream = c.StreamOffline
				}
				var text string
				err = stream(context.Background(), "instructions", "question", func(d string) error { text += d; return nil })
				if err != nil || text != "你好" {
					t.Fatalf("stream: %s, %v", text, err)
				}
			}
			if len(events) != 2 || events[0].ID == "" || events[0].ID != events[1].ID || events[0].Outcome != "started" || events[1].Outcome != "ok" ||
				events[1].Finished == nil || events[1].Model != "agent/"+fixtureRevision || events[1].Request != "upstream-call" || events[1].Response != "response" ||
				events[1].Resolved != "actual" || string(events[1].Usage) != `{"total_tokens":31}` {
				t.Fatalf("unexpected receipts: %#v", events)
			}
		})
	}
	if calls.Load() != 4 {
		t.Fatalf("paid calls: %d", calls.Load())
	}
}

func TestAuthBoundsAndTaskIsolation(t *testing.T) {
	h, _ := setup(t, func(w http.ResponseWriter, _ *http.Request) {
		t.Error("rejected request reached provider")
		w.WriteHeader(500)
	})
	const good = `{"revision":"route-v1","instructions":"sys","input":"q"}`
	for _, test := range []struct {
		name, body string
		status     int
	}{
		{"missing", good, 401}, {"wrong", good, 401}, {"duplicate", good, 401},
		{"model", `{"model":"bad",` + good[1:], 400}, {"address", `{"url":"https://example.org",` + good[1:], 400},
		{"trailing", good + good, 400}, {"oversize", strings.Repeat(" ", gateway.MaxInferenceBody) + good, 400},
		{"stale", strings.Replace(good, "route-v1", "wrong", 1), 409}, {"saturated", good, 429},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, gateway.StreamPath, strings.NewReader(test.body))
			req.Header.Set("Content-Type", "application/json")
			if test.name != "missing" {
				req.Header.Set("Authorization", "Bearer "+fixtureToken)
			}
			switch test.name {
			case "wrong":
				req.Header.Set("Authorization", "Bearer anything")
			case "duplicate":
				req.Header.Add("Authorization", "Bearer "+fixtureToken)
			case "saturated":
				for i := 0; i < cap(h.slots); i++ {
					h.slots <- struct{}{}
				}
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			if w.Code != test.status {
				t.Fatalf("status %d", w.Code)
			}
		})
	}
	for _, variable := range []string{"FOLIO_AGENT_TOKEN", "FOLIO_AGENT_URL", "FOLIO_AGENT_REVISION"} {
		t.Run("missing "+variable, func(t *testing.T) {
			t.Setenv(variable, "")
			if _, err := aiprovider.CompanionConfig(); err == nil {
				t.Fatal("incomplete agent fell back to provider")
			}
			if _, err := aiprovider.Config("MATCH_AI"); err == nil {
				t.Fatal("matching fell back to provider")
			}
		})
	}
	if _, err := aiprovider.TypeSafe(); err == nil {
		t.Fatal("TypeSafe bypassed agent mode")
	}
}

func TestCancellationStopsUpstream(t *testing.T) {
	cancelled := make(chan struct{})
	setup(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(cancelled)
		case <-time.After(4 * time.Second):
			t.Error("provider call was not cancelled")
		}
	})
	c, err := aiprovider.CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err = c.Stream(ctx, "sys", "prompt", func(string) error { cancel(); return nil })
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation on first delta, got %v", err)
	}
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("cancellation did not reach provider")
	}
}

func TestNoRetryOrCredentialRedirect(t *testing.T) {
	for _, failure := range []string{"redirect", "upstream-redirect", "disconnect", "busy", "broken-stream"} {
		t.Run(failure, func(t *testing.T) {
			var calls atomic.Int32
			trap := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("redirect followed"); w.WriteHeader(500) }))
			defer trap.Close()
			bad := func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				switch failure {
				case "redirect", "upstream-redirect":
					http.Redirect(w, r, trap.URL, 307)
				case "disconnect":
					conn, _, _ := w.(http.Hijacker).Hijack()
					_ = conn.Close()
				case "busy":
					w.WriteHeader(503)
					fmt.Fprint(w, "provider-secret")
				case "broken-stream":
					w.Header().Set("Content-Type", "text/event-stream")
					fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
				}
			}
			setup(t, bad)
			if failure == "redirect" {
				agent := httptest.NewServer(http.HandlerFunc(bad))
				defer agent.Close()
				t.Setenv("FOLIO_AGENT_URL", agent.URL)
			}
			c, err := aiprovider.CompanionConfig()
			if err != nil {
				t.Fatal(err)
			}
			err = c.Stream(context.Background(), "sys", "prompt", func(string) error { return nil })
			if err == nil || calls.Load() != 1 || strings.Contains(err.Error(), "provider-secret") {
				t.Fatalf("got %v after %d calls", err, calls.Load())
			}
		})
	}
}
