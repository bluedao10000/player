package scheduler

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"

	"anime-agent/api/internal/agentclient"
	"anime-agent/api/internal/testsupport"
	sqltest "anime-agent/api/internal/testsupport/fixtures"
	"errors"
	"testing"
	"time"
)

func TestHeartbeatGateCountsFailuresAndThrottlesUnchangedState(t *testing.T) {
	start := time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC)
	var gate heartbeatGate

	state, consecutive, write := gate.observe(errors.New("first"), start)
	if state != "failed" || consecutive != 1 || !write {
		t.Fatalf("first failure = (%q, %d, %t)", state, consecutive, write)
	}
	gate.committed(state, start)

	state, consecutive, write = gate.observe(errors.New("second"), start.Add(10*time.Second))
	if state != "failed" || consecutive != 2 || write {
		t.Fatalf("throttled failure = (%q, %d, %t)", state, consecutive, write)
	}

	state, consecutive, write = gate.observe(errors.New("third"), start.Add(30*time.Second))
	if state != "failed" || consecutive != 3 || !write {
		t.Fatalf("failure at throttle boundary = (%q, %d, %t)", state, consecutive, write)
	}
	gate.committed(state, start.Add(30*time.Second))

	state, consecutive, write = gate.observe(nil, start.Add(31*time.Second))
	if state != "success" || consecutive != 0 || !write {
		t.Fatalf("recovery = (%q, %d, %t)", state, consecutive, write)
	}
	gate.committed(state, start.Add(31*time.Second))

	state, consecutive, write = gate.observe(nil, start.Add(61*time.Second))
	if state != "success" || consecutive != 0 || !write {
		t.Fatalf("success at throttle boundary = (%q, %d, %t)", state, consecutive, write)
	}
}

func TestAgentStatusWire(t *testing.T) {
	const key = "fixture-status-key-xxxxxxxxxxxxxxxxxxxxxxxx"
	for _, tc := range []struct {
		name, body string
		lane       agentclient.Lane
		status     int
		wantError  string
	}{
		{"legacy", `{"version":"dev","startedAt":"now","executions":{"media":1,"configuration":2}}`, agentclient.Legacy, 200, ""},
		{"strict CN", `{"version":"v1.2.3","startedAt":"2026-01-02T00:00:00Z","executions":{"planning":0,"configuration_detail":3},"instanceId":"reader-cn","profile":"reader"}`, agentclient.ReaderCN, 200, ""},
		{"strict producer", `{"version":"v1.2.3","startedAt":"2026-01-02T00:00:00Z","executions":{},"instanceId":"producer","profile":"producer"}`, agentclient.Producer, 200, ""},
		{"wrong instance", `{"version":"dev","startedAt":"now","executions":{},"instanceId":"reader-global","profile":"reader"}`, agentclient.ReaderCN, 200, "identity"},
		{"wrong profile", `{"version":"dev","startedAt":"now","executions":{},"instanceId":"reader-cn","profile":"producer"}`, agentclient.ReaderCN, 200, "identity"},
		{"missing identity", `{"version":"dev","startedAt":"now","executions":{}}`, agentclient.ReaderCN, 200, "identity"},
		{"negative", `{"version":"dev","startedAt":"now","executions":{"media":-1}}`, agentclient.Legacy, 200, "execution"},
		{"null count", `{"version":"dev","startedAt":"now","executions":{"media":null}}`, agentclient.Legacy, 200, "execution"},
		{"absent start", `{"version":"dev","executions":{}}`, agentclient.Legacy, 200, "metadata"},
		{"trailing", `{"version":"dev","startedAt":"now","executions":{}}[]`, agentclient.Legacy, 200, "invalid agent response"},
		{"oversize", "{}" + strings.Repeat(" ", 64<<10), agentclient.Legacy, 200, "invalid agent response"},
		{"credential as label", fmt.Sprintf(`{"version":"%s","startedAt":"now","executions":{}}`, key), agentclient.Producer, 200, "metadata"},
		{"denied", key, agentclient.ReaderCN, 401, "HTTP 401"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				expected := key
				if tc.lane == agentclient.Legacy {
					expected = ""
				}
				if r.Method != "GET" || r.URL.Path != "/internal/status" || r.Header.Get("X-Folio-Agent-Token") != expected || r.Header.Get("Authorization") != "" {
					t.Error("invalid status request")
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			keys := map[agentclient.Scope]string{agentclient.StatusScope: key}
			if tc.lane == agentclient.Legacy {
				keys = nil
			}
			target, err := agentclient.NewTarget(tc.lane, server.URL, "", keys)
			if err != nil {
				t.Fatal(err)
			}
			got, err := fetchAgentStatus(t.Context(), target)
			if tc.wantError == "" {
				if err != nil || got.Version == "" || got.StartedAt == "" || got.Executions == nil {
					t.Fatalf("valid status rejected: %+v, %v", got, err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.wantError) || strings.Contains(err.Error(), key) {
				t.Fatalf("expected safe status error %q, got %v", tc.wantError, err)
			}
		})
	}
}

func TestAgentHeartbeatRowsArePerInstance(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	const node = "fixture-node"
	for i, lane := range []agentclient.Lane{agentclient.Producer, agentclient.ReaderCN, agentclient.Legacy} {
		profile := "reader"
		if lane == agentclient.Producer {
			profile = "producer"
		}
		key := fmt.Sprintf("fixture-status-%s-xxxxxxxxxxxxxxxxxxxxxxxx", lane)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			wire := map[string]any{"version": "dev-" + string(lane), "startedAt": "2026-01-02T00:00:00Z",
				"executions": map[string]int{"media": i, "planning": i + 1}}
			if lane != agentclient.Legacy {
				wire["instanceId"], wire["profile"] = lane, profile
				if r.Header.Get("X-Folio-Agent-Token") != key {
					t.Error("status scope mismatch")
					w.WriteHeader(403)
					return
				}
			}
			json.NewEncoder(w).Encode(wire)
		}))
		t.Cleanup(server.Close)
		keys := map[agentclient.Scope]string{agentclient.StatusScope: key}
		if lane == agentclient.Legacy {
			keys = nil
		}
		target, err := agentclient.NewTarget(lane, server.URL, "", keys)
		if err != nil {
			t.Fatal(err)
		}
		reportAgentStatus(ctx, agentStatusReporter(db, node, target), target)
	}
	rows, err := db.Query(ctx, sqltest.AgentHeartbeatRows, node)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := map[string]string{node + "/agent": "dev-legacy", node + "/agent/producer": "dev-producer", node + "/agent/reader-cn": "dev-reader-cn"}
	for rows.Next() {
		var worker, loop, role, version string
		var executions map[string]int
		if err := rows.Scan(&worker, &loop, &role, &version, &executions); err != nil ||
			want[worker] != version || loop != "agent" || role != "agent" || len(executions) != 2 {
			t.Fatalf("unexpected heartbeat %q %q %q %q %v: %v", worker, loop, role, version, executions, err)
		}
		delete(want, worker)
	}
	if err := rows.Err(); err != nil || len(want) != 0 {
		t.Fatalf("missing heartbeat rows: %v, %v", want, err)
	}
}
