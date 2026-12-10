package modelusage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"anime-agent/api/internal/agentclient"
)

const usageKey = "fixture-usage-key-xxxxxxxxxxxxxxxxxxxxxxxx"

func usageTarget(t *testing.T, endpoint string) agentclient.Target {
	t.Helper()
	target, err := agentclient.NewTarget(agentclient.ReaderCN, endpoint, "", map[agentclient.Scope]string{
		agentclient.UsageScope: usageKey,
	})
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func TestPullValidatesWholeDeliveryEnvelope(t *testing.T) {
	first, second := NewID(), NewID()
	entry := func(id string) string { return fmt.Sprintf(`{"event_id":%q,"event":{}}`, id) }
	many := make([]string, 51)
	for i := range many {
		many[i] = entry(NewID())
	}
	for _, tc := range []struct {
		name, body string
		ok         bool
	}{
		{"empty", "[]", true},
		{"null", "null", false},
		{"51", "[" + strings.Join(many, ",") + "]", false},
		{"duplicate", "[" + entry(first) + "," + entry(first) + "]", false},
		{"malformed", "[" + entry(first) + "," + entry("malformed") + "]", false},
		{"uppercase", "[" + entry(strings.ToUpper(second)) + "]", false},
		{"missing event", fmt.Sprintf(`[%s,{"event_id":%q}]`, entry(first), second), false},
		{"null event", fmt.Sprintf(`[%s,{"event_id":%q,"event":null}]`, entry(first), second), false},
		{"invalid UTF-8", fmt.Sprintf(`[%s,{"event_id":%q,"event":{"subject":"%s"}}]`, entry(first), second, "\xff"), false},
		{"truncated", "[" + entry(first), false},
		{"oversize", "[]" + strings.Repeat(" ", 2<<20), false},
		{"trailing", "[]{}", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/internal/model-usage" || r.Header.Get("X-Folio-Agent-Token") != usageKey {
					t.Error("unexpected usage request or ACK")
				}
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			err := pull(t.Context(), usageTarget(t, server.URL), func(context.Context, Event) error {
				t.Error("invalid or empty envelope reached Save")
				return errors.New("unexpected receipt")
			})
			if tc.ok && err != nil || !tc.ok && !errors.Is(err, agentclient.ErrInvalidReply) {
				t.Fatalf("pull error: %v", err)
			}
		})
	}
}

func TestPullAcknowledgesExactDeliveryIDsAfterSuccessfulSaves(t *testing.T) {
	deliveries := []Delivery{{ID: NewID(), Event: Event{ID: NewID(), IdempotencyKey: "metering-first"}},
		{ID: NewID(), Event: Event{ID: NewID(), IdempotencyKey: "metering-second"}}}
	wantIDs := []string{deliveries[0].ID, deliveries[1].ID}
	var acks atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if values := r.Header.Values("X-Folio-Agent-Token"); len(values) != 1 || values[0] != usageKey || r.Header.Get("Authorization") != "" {
			t.Error("wrong credentials")
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /internal/model-usage":
			json.NewEncoder(w).Encode(deliveries)
		case "POST /internal/model-usage/ack":
			var ids []string
			if json.NewDecoder(r.Body).Decode(&ids) != nil || !reflect.DeepEqual(ids, wantIDs) {
				t.Error("ACK must use this origin's ordered delivery IDs")
			}
			if acks.Add(1) == 1 {
				w.WriteHeader(503)
				io.WriteString(w, usageKey)
				return
			}
			w.WriteHeader(204)
		default:
			t.Error("unexpected usage route")
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	target := usageTarget(t, server.URL)

	var saved []string
	save := func(_ context.Context, event Event) error {
		saved = append(saved, event.ID)
		return nil
	}
	conflicting := func(ctx context.Context, event Event) error {
		if event.ID == deliveries[1].Event.ID {
			return errors.New(usageKey)
		}
		return save(ctx, event)
	}
	if err := pull(t.Context(), target, conflicting); err == nil || strings.Contains(err.Error(), usageKey) ||
		acks.Load() != 0 || !reflect.DeepEqual(saved, []string{deliveries[0].Event.ID}) {
		t.Fatalf("partial failure got ACK or unsafe error: %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if err := pull(ctx, target, func(ctx context.Context, event Event) error {
		if event.ID == deliveries[1].Event.ID {
			cancel()
		}
		return save(ctx, event)
	}); !errors.Is(err, context.Canceled) || acks.Load() != 0 {
		t.Fatalf("cancelled pull: %v", err)
	}
	saved = nil
	if err := pull(t.Context(), target, save); err == nil || strings.Contains(err.Error(), usageKey) || acks.Load() != 1 {
		t.Fatalf("failed ACK: %v", err)
	}
	if err := pull(t.Context(), target, save); err != nil || acks.Load() != 2 {
		t.Fatalf("replayed ACK: %v", err)
	}
	a, b := deliveries[0].Event.ID, deliveries[1].Event.ID
	if !reflect.DeepEqual(saved, []string{a, b, a, b}) {
		t.Fatalf("receipt save order: %v", saved)
	}
}
