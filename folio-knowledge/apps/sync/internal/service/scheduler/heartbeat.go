package scheduler

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"anime-agent/api/internal/agentclient"
	ops "anime-agent/api/internal/repository/queries/ops"
	"github.com/jackc/pgx/v5/pgxpool"
)

var validNodeName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$")

func requireNodeName() (string, error) {
	node := strings.TrimSpace(os.Getenv("OPS_NODE_NAME"))
	if !validNodeName.MatchString(node) {
		return "", errors.New("OPS_NODE_NAME is required and must contain only letters, numbers, hyphens, or underscores")
	}
	return node, nil
}

type heartbeatGate struct {
	lastState         string
	lastWriteAt       time.Time
	consecutiveErrors int
}

func (g *heartbeatGate) observe(err error, at time.Time) (string, int, bool) {
	state := "success"
	if err == nil {
		g.consecutiveErrors = 0
	} else {
		state = "failed"
		g.consecutiveErrors++
	}
	write := g.lastState != state || g.lastWriteAt.IsZero() || at.Sub(g.lastWriteAt) >= 30*time.Second
	return state, g.consecutiveErrors, write
}

func (g *heartbeatGate) committed(state string, at time.Time) {
	g.lastState = state
	g.lastWriteAt = at
}

type loopReporter struct {
	db           *pgxpool.Pool
	beat         ops.Heartbeat
	agentFailure bool
	gate         heartbeatGate
}

func newLoopReporter(db *pgxpool.Pool, node, role, loop string, interval time.Duration, agentFailure bool) *loopReporter {
	return &loopReporter{
		db: db,
		beat: ops.Heartbeat{
			WorkerID:        node + "/" + role,
			Loop:            loop,
			Role:            role,
			Node:            node,
			Version:         ops.Version(),
			ExpectedSeconds: max(1, int(interval/time.Second)),
		},
		agentFailure: agentFailure,
	}
}

func (r *loopReporter) record(ctx context.Context, cause error, executions []byte) {
	if ctx.Err() != nil {
		return
	}
	now := time.Now()
	state, consecutive, write := r.gate.observe(cause, now)
	if !write {
		return
	}
	beat := r.beat
	beat.Executions = executions
	var err error
	if cause == nil {
		err = ops.WriteHeartbeatSuccess(ctx, r.db, beat)
	} else if r.agentFailure {
		err = ops.WriteAgentHeartbeatFailure(ctx, r.db, beat, cause.Error(), consecutive)
	} else {
		err = ops.WriteHeartbeatFailure(ctx, r.db, beat, cause.Error(), consecutive)
	}
	if err != nil {
		log.Printf("ops heartbeat %s/%s: %v", beat.WorkerID, beat.Loop, err)
		return
	}
	r.gate.committed(state, now)
}

func reportLoop(ctx context.Context, reporter *loopReporter, label string, err error) {
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		log.Printf("%s: %v", label, err)
	}
	reporter.record(ctx, err, nil)
}

func addCycleError(ctx context.Context, result *error, label string, err error) {
	if err == nil || ctx.Err() != nil {
		return
	}
	log.Printf("%s: %v", label, err)
	*result = errors.Join(*result, err)
}

type agentStatus struct {
	Version    string         `json:"version"`
	StartedAt  string         `json:"startedAt"`
	Executions map[string]int `json:"executions"`
}

var statusVersion = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+/-]{0,127}$`)
var statusLabel = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)

func fetchAgentStatus(ctx context.Context, target agentclient.Target) (agentStatus, error) {
	var result agentStatus
	resp, err := agentclient.Do(ctx, target, agentclient.Status, agentclient.Args{}, nil)
	if err != nil {
		return result, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return result, agentclient.HTTPError(target, agentclient.Status, resp.StatusCode)
	}
	var wire struct {
		Version, StartedAt, InstanceID, Profile string
		Executions                              map[string]*int
	}
	if err = agentclient.ReadJSON(resp.Body, 64<<10, &wire); err != nil {
		return result, err
	}
	if !statusVersion.MatchString(wire.Version) || target.Redact(wire.Version) != wire.Version ||
		wire.StartedAt == "" || target.Redact(wire.StartedAt) != wire.StartedAt || wire.Executions == nil {
		return result, errors.New("agent status metadata is invalid")
	}
	if target.Strict() {
		profile := "reader"
		if target.Lane() == agentclient.Producer {
			profile = "producer"
		}
		if wire.InstanceID != string(target.Lane()) || wire.Profile != profile {
			return result, errors.New("agent status identity does not match the configured lane and profile")
		}
	} else if (wire.InstanceID != "" && (!statusLabel.MatchString(wire.InstanceID) || target.Redact(wire.InstanceID) != wire.InstanceID)) ||
		(wire.Profile != "" && wire.Profile != "reader" && wire.Profile != "producer") {
		return result, errors.New("legacy agent status identity is invalid")
	}
	result = agentStatus{Version: wire.Version, StartedAt: wire.StartedAt, Executions: make(map[string]int, len(wire.Executions))}
	for kind, count := range wire.Executions {
		if count == nil || *count < 0 || !statusLabel.MatchString(kind) || target.Redact(kind) != kind {
			return agentStatus{}, errors.New("agent status execution count or label is invalid")
		}
		result.Executions[kind] = *count
	}
	return result, nil
}

func agentStatusReporter(db *pgxpool.Pool, node string, target agentclient.Target) *loopReporter {
	reporter := newLoopReporter(db, node, "agent", "agent", 30*time.Second, true)
	if target.Strict() {
		reporter.beat.WorkerID += "/" + string(target.Lane())
	}
	return reporter
}

func startAgentStatusLoop(ctx context.Context, db *pgxpool.Pool, node string, target agentclient.Target, jobs *sync.WaitGroup) {
	jobs.Go(func() {
		reporter := agentStatusReporter(db, node, target)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for ctx.Err() == nil {
			reportAgentStatus(ctx, reporter, target)
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}

func reportAgentStatus(ctx context.Context, reporter *loopReporter, target agentclient.Target) {
	status, err := fetchAgentStatus(ctx, target)
	if err != nil {
		reportLoop(ctx, reporter, "agent status "+string(target.Lane()), err)
		return
	}
	reporter.beat.Version = status.Version
	executions, err := json.Marshal(status.Executions)
	if err != nil {
		reportLoop(ctx, reporter, "agent status "+string(target.Lane()), err)
		return
	}
	reporter.record(ctx, nil, executions)
}

func startDailySnapshotLoop(ctx context.Context, db *pgxpool.Pool, node, role string, jobs *sync.WaitGroup) {
	jobs.Go(func() {
		reporter := newLoopReporter(db, node, role, "daily-snapshot", time.Minute, false)
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for ctx.Err() == nil {
			day, due := ops.BeijingSnapshotDay(time.Now())
			var err error
			if due {
				err = ops.TakeDailySnapshot(ctx, db, day)
			}
			reportLoop(ctx, reporter, "daily snapshot", err)
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}
