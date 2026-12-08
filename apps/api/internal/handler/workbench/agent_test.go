package workbench

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"anime-agent/api/internal/agentclient"
)

func TestReadAgentEventsStreamsAndHonorsCancellation(t *testing.T) {
	const id agentclient.UUID = "12345678-1234-4123-8765-123456789abc"
	const key = "fixture-workbench-producer-xxxxxxxxxxxxxxxx"
	const split = 18
	for _, disconnect := range []bool{false, true} {
		name := "receipt"
		if disconnect {
			name = "disconnect"
		}
		t.Run(name, func(t *testing.T) {
			release := make(chan struct{})
			upstreamDone := make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer close(upstreamDone)
				if r.Header.Get("X-Folio-Agent-Token") != key || r.Header.Get("Authorization") != "" ||
					r.URL.Path != "/internal/workbench/runs/"+string(id) {
					t.Error("workbench route or credentials changed")
				}
				encoder := json.NewEncoder(w)
				encoder.Encode(upstreamEvent{Type: "token", Text: "early " + key[:split]})
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
					return
				case <-release:
					encoder.Encode(upstreamEvent{Type: "token", Text: key[split:] + " fixture"})
					encoder.Encode(map[string]any{"type": "done", "receipt": map[string]string{"id": string(id)}})
				}
			}))
			defer server.Close()
			target, err := agentclient.NewTarget(agentclient.Producer, server.URL, "", map[agentclient.Scope]string{agentclient.ProducerScope: key})
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			var worker sync.WaitGroup
			defer worker.Wait()
			defer cancel()
			events, failure := make(chan upstreamEvent), make(chan error, 1)
			worker.Go(func() {
				defer close(events)
				failure <- readAgentEvents(ctx, target, id, []byte("{}"), events)
			})
			select {
			case event := <-events:
				if event.Type != "token" || event.Text != "early " {
					t.Fatalf("wrong initial event: %+v", event)
				}
			case <-ctx.Done():
				t.Fatal("upstream token was buffered")
			}
			if disconnect {
				cancel()
			} else {
				close(release)
				for _, want := range []string{"[redacted] ", "fixture"} {
					select {
					case event := <-events:
						if event.Type != "token" || event.Text != want {
							t.Fatalf("wrong redacted text: %+v", event)
						}
					case <-ctx.Done():
						t.Fatal("redacted token did not arrive")
					}
				}
				select {
				case event := <-events:
					if event.Type != "done" || event.Receipt == nil || event.Receipt.ID != string(id) {
						t.Fatalf("final receipt missing: %+v", event)
					}
				case <-ctx.Done():
					t.Fatal("upstream completion did not arrive")
				}
			}
			select {
			case <-upstreamDone:
			case <-time.After(5 * time.Second):
				t.Fatal("upstream request remained active")
			}
			if err := <-failure; !disconnect && err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPlanValidationRedactsRetainedText(t *testing.T) {
	const key = "fixture-workbench-plan-key-xxxxxxxxxxxxxxxx"
	target, err := agentclient.NewTarget(agentclient.Producer, "https://agent.invalid", "", map[agentclient.Scope]string{agentclient.ProducerScope: key})
	if err != nil {
		t.Fatal(err)
	}
	plan := proposedPlan{WorkID: "work", Title: "Title " + key, Objective: "Objective " + key,
		Tasks: []plannedTask{{Title: "Task " + key, Priority: "high"}}}
	title, objective, tasks, err := plan.validate("work", target.Redact)
	if err != nil || title != "Title [redacted]" || objective != "Objective [redacted]" ||
		len(tasks) != 1 || tasks[0]["title"] != "Task [redacted]" {
		t.Fatalf("invalid retained plan: %q, %q, %v, %v", title, objective, tasks, err)
	}
}
