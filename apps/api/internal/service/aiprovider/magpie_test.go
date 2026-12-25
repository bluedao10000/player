package aiprovider

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type magpieTransport func(*http.Request) (*http.Response, error)

func (f magpieTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestRemoteMagpieOnly(t *testing.T) {
	t.Setenv("CONTENT_AI_MODE", "magpie-only")
	t.Setenv("MAGPIE_BASE_URL", "https://gateway.example/v1")
	t.Setenv("MAGPIE_CONTENT_MODEL", "codex/fixture")
	t.Setenv("MAGPIE_API_KEY", "test-mp")
	t.Setenv("OPENAI_API_KEY", "unused")
	for _, prefix := range []string{"EXPLORATION_MODEL", "MATCH_AI"} {
		t.Setenv(prefix+"_BASE_URL", "https://api.openai.com/v1")
		t.Setenv(prefix+"_MODEL", "unused")
		t.Setenv(prefix+"_API_KEY", "unused")
	}
	c, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	match, err := Config("MATCH_AI")
	if err != nil || match.Base != "https://gateway.example/v1" || match.key != "test-mp" || match.Model != "codex/fixture" {
		t.Fatalf("match routing: %v", err)
	}
	for _, tc := range []struct {
		name   string
		status int
	}{{"stream", 200}, {"redirect", 307}, {"unavailable", 503}, {"disconnected", 0}, {"cancelled", -1}} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			client := *streamHTTP
			client.Transport = magpieTransport(func(req *http.Request) (*http.Response, error) {
				calls++
				var p streamPayload
				if req.URL.String() != "https://gateway.example/v1/chat/completions" || req.Header.Get("Authorization") != "Bearer test-mp" || json.NewDecoder(req.Body).Decode(&p) != nil || p.Model != "codex/fixture" || !p.Stream {
					t.Error("unexpected request to model provider")
				}
				if tc.status <= 0 {
					return nil, errors.New("gateway unavailable")
				}
				header := make(http.Header)
				header.Set("Content-Type", "text/event-stream")
				if tc.status == 307 {
					header.Set("Location", "https://api.openai.com/v1/chat/completions")
				}
				body := "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
				return &http.Response{StatusCode: tc.status, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			wantCalls := 1
			if tc.status < 0 {
				cancel()
				wantCalls = 0
			}
			var reply string
			err := c.streamWithTimeout(ctx, &client, "system", "question", func(s string) error { reply += s; return nil })
			if calls != wantCalls {
				t.Fatalf("attempts=%d, want %d", calls, wantCalls)
			}
			if tc.status == 200 {
				if err != nil || reply != "ok" {
					t.Fatalf("reply=%q err=%v", reply, err)
				}
			} else if err == nil || reply != "" {
				t.Fatal("failed gateway should return an error without a reply")
			}
		})
	}
	t.Setenv("MAGPIE_API_KEY", "")
	if _, err := CompanionConfig(); err == nil {
		t.Fatal("unexpected fallback to direct credentials")
	}
	if _, err := Config("MATCH_AI"); err == nil {
		t.Fatal("unexpected fallback to match credentials")
	}
}
