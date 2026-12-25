package aiprovider

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio.local/apps/agent/gateway"
	"folio.local/apps/agent/modelusage"
)

func TestAgentOnlyDialsPrivateIPs(t *testing.T) {
	for _, host := range []string{"203.0.113.12:443", "169.254.169.254:80", "[::ffff:198.51.100.1]:443", "[2001:db8::1]:443", "invalid:443"} {
		if err := privateDial("tcp", host, nil); err == nil {
			t.Errorf("accepted %q", host)
		}
	}
	for _, host := range []string{"10.2.3.4:443", "100.64.1.1:443", "127.0.0.1:4326", "[::1]:443", "[fd42::1]:443"} {
		if err := privateDial("tcp", host, nil); err != nil {
			t.Errorf("rejected %q", host)
		}
	}
	for _, base := range []string{"https://user@agent.lan", "https://agent.lan?key=secret", "https://agent.lan#redirect", "https://agent.lan/foo", "https://agent.lan:0", "https://agent.lan:65536", "http://10.2.3.4", "http://agent", "https://203.0.113.1", "http://localhost:4326", "ftp://127.0.0.1"} {
		if gateway.AgentOrigin(base) {
			t.Errorf("unexpected origin %q", base)
		}
	}
	for _, base := range []string{"http://127.0.0.1:4326", "http://[::1]", "https://agent.lan", "https://10.2.3.4:443"} {
		if !gateway.AgentOrigin(base) {
			t.Errorf("rejected origin %q", base)
		}
	}
}

func TestAgentTLSAndDispatchFailure(t *testing.T) {
	var calls atomic.Int32
	token := strings.Repeat("x", 32)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("wrong credential")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"delta\":\"ok\"}\n\ndata: {\"receipt\":{\"status\":200,\"outcome\":\"ok\"}}\n\n")
	}))
	defer server.Close()
	t.Setenv("FOLIO_AGENT_URL", server.URL)
	t.Setenv("FOLIO_AGENT_TOKEN", token)
	t.Setenv("FOLIO_AGENT_REVISION", "r1")
	t.Setenv("CONTENT_AI_MODE", "agent")
	c, err := CompanionConfig()
	if err != nil {
		t.Fatal(err)
	}
	run := func() error {
		return c.Stream(context.Background(), "sys", "prompt", func(string) error { return nil })
	}
	if run() == nil || calls.Load() != 0 {
		t.Fatal("untrusted TLS accepted")
	}
	ca := x509.NewCertPool()
	ca.AddCert(server.Certificate())
	original := agentHTTP
	transport := original.Transport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{RootCAs: ca}
	client := *original
	client.Transport = transport
	agentHTTP = &client
	defer func() { agentHTTP = original; transport.CloseIdleConnections() }()
	c.Record = func(context.Context, modelusage.Event) error { return errors.New("no ledger") }
	if run() == nil || calls.Load() != 0 {
		t.Fatal("paid call despite failed dispatch")
	}
	c.Record = nil
	if err := run(); err != nil || calls.Load() != 1 {
		t.Fatalf("private TLS: %v", err)
	}
}

func TestAgentTruncatedStreamAndDeadline(t *testing.T) {
	tests := []string{
		"",
		"data: {\"delta\":\"partial\"}\n\n",
		"data: {\"delta\":\"partial\"}\n\ndata: {\"receipt\":{\"status\":200,\"outcome\":\"ok\"}}\n",
		"data: {\"receipt\":{\"status\":200,\"outcome\":\"ok\"}}\n\n",
		"data: {\"delta\":\"" + strings.Repeat("a", maxTextBytes+1) + "\"}\n\n",
	}
	for i, raw := range tests {
		if err := readAgentEvents(context.Background(), strings.NewReader(raw), &modelusage.Event{}, func(string) error { return nil }, nil); err == nil {
			t.Errorf("accepted bad stream %d", i)
		}
	}
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	err := readAgentEvents(ctx, strings.NewReader(""), &modelusage.Event{}, func(string) error { return nil }, nil)
	var streamErr *StreamError
	if !errors.As(err, &streamErr) || streamErr.Code != "upstream_timeout" {
		t.Fatalf("deadline: %v", err)
	}
}
