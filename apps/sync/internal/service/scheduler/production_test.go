package scheduler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"anime-agent/api/internal/agentclient"
	"anime-agent/api/internal/config"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/service/modelusage"
	"anime-agent/api/internal/testsupport"
	sqltest "anime-agent/api/internal/testsupport/fixtures"
)

func TestLaneUsageRecovery(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	t.Setenv("KNOWLEDGE_ARCHIVE_DIR", t.TempDir())
	active, legacy := modelusage.RecoveryDir(), t.TempDir()
	now := time.Now().UTC()
	e := modelusage.Event{Purpose: "image", Operation: "images/edits", Subject: "fixture", Endpoint: "https://fixture.invalid/v1", Model: "art", Started: now, Finished: &now, Outcome: "ok", Usage: json.RawMessage(`{"total_tokens":5}`)}
	for _, dir := range []string{active, legacy} {
		e.ID = modelusage.NewID()
		if err := modelusage.Deliver(ctx, nil, dir, e); err != nil {
			t.Fatal(err)
		}
	}
	e.ID = modelusage.NewID()
	deliveryID := modelusage.NewID()
	var acks atomic.Int32
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /internal/model-usage":
			json.NewEncoder(w).Encode([]modelusage.Delivery{{ID: deliveryID, Event: e}})
		case "POST /internal/model-usage/ack":
			acks.Add(1)
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer agent.Close()
	target, err := agentclient.NewTarget(agentclient.Legacy, agent.URL, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(legacy, "missing")
	for i, tc := range []struct {
		lane, old string
		rows      int
	}{
		{"research", "", 1},      // Only the Pi receipt, even with files in the active outbox.
		{"media", legacy, 1},     // Same env_file and archive as research.
		{"research", legacy, 3},  // Both file outboxes are now consumed.
		{"research", missing, 3}, // Report the bad path and still acknowledge Pi.
	} {
		t.Setenv(modelusage.LegacyOutboxEnv, tc.old)
		err := syncLaneUsage(ctx, db, tc.lane, target)
		if tc.old == missing {
			if !errors.Is(err, os.ErrNotExist) || !strings.Contains(err.Error(), missing) {
				t.Fatalf("missing legacy outbox: %v", err)
			}
		} else if err != nil {
			t.Fatal(err)
		}
		if got := acks.Load(); got != int32(i+1) {
			t.Fatalf("%s: %d acknowledged batches after %d cycles", tc.lane, got, i+1)
		}
		var rows, tokens int
		if err := db.QueryRow(ctx, sqltest.ReceiptTotals).Scan(&rows, &tokens); err != nil || rows != tc.rows || tokens != 5*tc.rows {
			t.Fatalf("%s: got %d rows, %d tokens, %v", tc.lane, rows, tokens, err)
		}
	}
}

func TestOwnedAgentUsageLoops(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	var logs bytes.Buffer
	previousLog := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(previousLog)
	type origin struct {
		key            string
		delivery       modelusage.Delivery
		server         *httptest.Server
		denied         atomic.Bool
		retained       atomic.Bool
		gets           atomic.Int32
		attempts, acks chan bool
	}
	newOrigin := func(name, prefix string) *origin {
		now := time.Now().UTC()
		o := &origin{
			key: "usage-fixture-" + name + "-xxxxxxxxxxxxxxxxxxxxxx",
			delivery: modelusage.Delivery{
				ID: modelusage.NewID(),
				Event: modelusage.Event{ID: modelusage.NewID(), Purpose: "content", Operation: "conversation", Subject: "fixture:" + name,
					Endpoint: "https://fixture.invalid/v1", Model: "fixture", Started: now, Finished: &now, Outcome: "ok",
					Usage: json.RawMessage(`{"total_tokens":7}`)},
			},
			attempts: make(chan bool, 10), acks: make(chan bool, 10),
		}
		o.retained.Store(true)
		o.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Folio-Agent-Token") != o.key || r.Header.Get("Authorization") != "" {
				t.Error("wrong origin or scope")
				w.WriteHeader(403)
				return
			}
			switch r.Method + " " + r.URL.Path {
			case "GET /internal/model-usage":
				o.gets.Add(1)
				if o.denied.Load() {
					w.WriteHeader(401)
					_, _ = w.Write([]byte(o.key))
					o.attempts <- true
					return
				}
				batch := []modelusage.Delivery{}
				if o.retained.Load() {
					batch = append(batch, o.delivery)
				}
				json.NewEncoder(w).Encode(batch)
			case "POST /internal/model-usage/ack":
				var ids []string
				if json.NewDecoder(r.Body).Decode(&ids) != nil || len(ids) != 1 || ids[0] != o.delivery.ID {
					t.Error("ACK crossed agent origins")
					w.WriteHeader(400)
					return
				}
				o.retained.Store(false)
				w.WriteHeader(204)
				o.acks <- true
			default:
				t.Error("unexpected usage route")
				w.WriteHeader(404)
			}
		}))
		t.Cleanup(o.server.Close)
		t.Setenv(prefix+"_URL", o.server.URL)
		t.Setenv(prefix+"_TOKEN_USAGE", o.key)
		t.Setenv(prefix+"_TOKEN_STATUS", "status-fixture-"+name+"-yyyyyyyyyyyyyyyyyyyyyy")
		return o
	}

	producer := newOrigin("producer", "FOLIO_AGENT_PRODUCER")
	cn := newOrigin("reader-cn", "FOLIO_AGENT_READER_CN")
	global := newOrigin("reader-global", "FOLIO_AGENT_READER_GLOBAL")
	t.Setenv("KNOWLEDGE_RESEARCH_URL", "")
	t.Setenv("FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER", "work-fixture-producer-zzzzzzzzzzzzzzzzzzzzzz")
	global.denied.Store(true)
	load := func(targets string) []agentclient.Target {
		t.Helper()
		t.Setenv("FOLIO_AGENT_MONITOR_TARGETS", targets)
		cfg, err := config.LoadSync("research", false, false)
		if err != nil {
			t.Fatal(err)
		}
		return cfg.Agents.Monitors()
	}
	wait := func(c <-chan bool) {
		t.Helper()
		select {
		case <-c:
		case <-time.After(5 * time.Second):
			t.Fatal("owned usage loop did not produce a result")
		}
	}
	check := func(want int) {
		t.Helper()
		var rows, tokens int
		if err := db.QueryRow(ctx, sqltest.ReceiptTotals).Scan(&rows, &tokens); err != nil || rows != want || tokens != want*7 {
			t.Fatalf("usage ledger rows=%d tokens=%d: %v", rows, tokens, err)
		}
	}
	run := func(targets []agentclient.Target, waitResults func()) {
		t.Helper()
		runCtx, cancel := context.WithCancel(ctx)
		var jobs sync.WaitGroup
		defer func() { cancel(); jobs.Wait() }()
		startUsageLoops(runCtx, db, "fixture", "research-lane", targets, false, &jobs)
		waitResults()
	}
	run(load("producer,reader-cn"), func() {
		wait(producer.acks)
		wait(cn.acks)
	})
	if global.gets.Load() != 0 || !global.retained.Load() {
		t.Fatal("disabled Global outbox was accessed")
	}
	check(2)

	// The healthy agents can replay deliveries while Global authorization fails.
	producer.retained.Store(true)
	cn.retained.Store(true)
	run(load("producer,reader-cn,reader-global"), func() {
		wait(global.attempts)
		wait(producer.acks)
		wait(cn.acks)
	})
	if !global.retained.Load() || len(global.acks) != 0 {
		t.Fatal("denied target lost its batch")
	}
	if strings.Contains(logs.String(), global.key) {
		t.Fatal("denied status leaked a credential into logs")
	}
	check(2)
	global.denied.Store(false)
	run(load("reader-global"), func() { wait(global.acks) })
	check(3)
}

func TestProducerPlanningAndConfigurationWire(t *testing.T) {
	const id agentclient.UUID = "12345678-1234-4123-8765-123456789abc"
	const key = "fixture-producer-key-xxxxxxxxxxxxxxxxxxxxx"
	for _, tc := range []struct {
		name, reply         string
		planning            bool
		status, requestSize int
		tokens              int64
		ok                  bool
	}{
		{"planning", `{"tokens":24,"value":{"episodes":[2,3],"brief":"fixture brief"}}`, true, 200, 0, 24, true},
		{"planning wrong gaps", `{"tokens":24,"value":{"episodes":[4],"brief":"fixture brief"}}`, true, 200, 0, 24, false},
		{"planning missing receipt", `{"value":{"episodes":[2,3],"brief":"fixture brief"}}`, true, 200, 0, -1, false},
		{"planning 413", `{"tokens":24,"value":{"episodes":[2,3],"brief":"` + key + `"}}`, true, 413, 0, -1, false},
		{"planning request too large", "", true, 0, 100001, -1, false},
		{"planning oversize response", `{"tokens":24,"value":{"episodes":[2,3],"brief":"fixture brief"}}` + strings.Repeat(" ", 64000), true, 200, 0, -1, false},
		{"configuration spec", `{"tokens":24,"spec":{"title":"fixture"}}`, false, 200, 0, 24, true},
		{"configuration outline", `{"tokens":24,"outline":{"title":"fixture"}}`, false, 200, 0, 24, true},
		{"configuration null outline", `{"tokens":24,"outline":null}`, false, 200, 0, 24, false},
		{"configuration null spec", `{"tokens":24,"spec":null}`, false, 200, 0, 24, false},
		{"configuration array outline", `{"tokens":24,"outline":[]}`, false, 200, 0, 24, false},
		{"configuration primitive spec", `{"tokens":24,"spec":"fixture"}`, false, 200, 0, 24, false},
		{"configuration error with zero receipt", `{"tokens":0,"error":"` + key + `"}`, false, 200, 0, 0, false},
		{"configuration missing receipt", `{"spec":{"title":"fixture"}}`, false, 200, 0, -1, false},
		{"configuration 413", `{"tokens":0,"error":"` + key + `"}`, false, 413, 0, -1, false},
		{"configuration request too large", "", false, 0, 65537, -1, false},
		{"configuration oversize response", `{"tokens":24,"spec":{"title":"fixture"}}` + strings.Repeat(" ", 128<<10), false, 200, 0, -1, false},
		{"configuration trailing data", `{"tokens":24,"spec":{"title":"fixture"}}{}`, false, 200, 0, -1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				path := "/internal/episode-configuration/" + string(id)
				if tc.planning {
					path = "/internal/editor/" + string(id) + "/7/1/planning"
				}
				if r.Method != "POST" || r.URL.Path != path || r.Header.Get("X-Folio-Agent-Token") != key ||
					r.Header.Get("Authorization") != "" || r.Header.Get("Content-Type") != "application/json" {
					t.Error("producer route or credential mismatch")
				}
				var input map[string]any
				if json.NewDecoder(r.Body).Decode(&input) != nil || input["brief"] != "fixture" {
					t.Error("producer input changed")
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.reply)
			}))
			defer server.Close()
			target, err := agentclient.NewTarget(agentclient.Producer, server.URL, "", map[agentclient.Scope]string{agentclient.ProducerScope: key})
			if err != nil {
				t.Fatal(err)
			}
			var usage *int64
			var note string
			if tc.planning {
				payload := []byte(`{"brief":"fixture"}`)
				if tc.requestSize != 0 {
					payload = []byte(strings.Repeat(" ", tc.requestSize))
				}
				var stage string
				stage, note, usage = generatePlan(t.Context(), target, id, 7, []int32{2, 3}, payload)
				if (stage == "plan_validated") != tc.ok {
					t.Fatalf("planner stage %q: %s", stage, note)
				}
			} else {
				brief := "fixture"
				if tc.requestSize != 0 {
					brief = strings.Repeat("x", tc.requestSize)
				}
				input, reason := configurationPayload(configurationJob{
					Number: 2, Previous: json.RawMessage(`{}`), Brief: brief,
				})
				note = reason
				if reason == "" {
					var result knowledge.EpisodeConfiguration
					result, usage, note = generateConfiguration(t.Context(), target, id, input)
					if tc.ok && len(result.Spec) == 0 && len(result.Outline) == 0 {
						t.Fatal("empty configuration result")
					}
				}
				if (note == "") != tc.ok {
					t.Fatalf("configuration result: reason=%s", note)
				}
			}
			if (usage == nil) != (tc.tokens < 0) || usage != nil && *usage != tc.tokens || strings.Contains(note, key) {
				t.Fatalf("unexpected receipt or unsafe diagnostic: %v %q", usage, note)
			}
			if tc.requestSize != 0 && calls.Load() != 0 {
				t.Fatal("oversized request reached producer")
			}
			if tc.requestSize != 0 && (tc.planning && note != planInputTooLarge || !tc.planning && note != configurationInputTooLarge) {
				t.Fatalf("oversized request got a different failure: %q", note)
			}
		})
	}
}

func TestOversizedProducerInputLeavesNoReservation(t *testing.T) {
	for _, name := range []string{"planning", "configuration"} {
		t.Run(name, func(t *testing.T) {
			db := testsupport.Database(t)
			ctx := t.Context()
			if err := knowledge.Sweep(ctx, db, "tidepost-original", true, false); err != nil {
				t.Fatal(err)
			}
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				w.WriteHeader(http.StatusRequestEntityTooLarge)
			}))
			defer server.Close()
			target, err := agentclient.NewTarget(agentclient.Legacy, server.URL, "", nil)
			if err != nil {
				t.Fatal(err)
			}
			seed, run, want := sqltest.SeedOversizedPlanningRequest, draftPlan, planInputTooLarge
			if name == "configuration" {
				seed, run, want = sqltest.SeedOversizedConfigurationRequest, prepareConfiguration, configurationInputTooLarge
			}
			id := modelusage.NewID()
			if _, err = db.Exec(ctx, seed, id); err != nil {
				t.Fatal(err)
			}
			if err = run(ctx, db, target); err != nil {
				t.Fatal(err)
			}
			var stage string
			var paused, reason *string
			var reserved, reservations int64
			err = db.QueryRow(ctx, sqltest.LocalProductionInputFailure, id, name == "planning").Scan(&stage, &reserved, &paused, &reservations, &reason)
			if err != nil || stage != "blocked" || reserved != 0 || reservations != 0 || paused != nil || reason == nil || *reason != want || calls.Load() != 0 {
				t.Fatalf("local rejection: stage=%q reserved=%d reservations=%d paused=%v reason=%v dispatches=%d err=%v",
					stage, reserved, reservations, paused, reason, calls.Load(), err)
			}
		})
	}
}
