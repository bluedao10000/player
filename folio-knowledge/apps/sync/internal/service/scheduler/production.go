package scheduler

import (
	"context"
	"errors"
	"log"
	"os"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"anime-agent/api/internal/agentclient"
	"anime-agent/api/internal/config"
	queries "anime-agent/api/internal/repository/queries/knowledge"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/service/modelusage"
)

// Split the episode scheduler by the location of its model gateway and artwork.
// Existing single-node deployments retain their original scheduler.
func RunLane(ctx context.Context, db *pgxpool.Pool, lane string, cfg config.Sync) error {
	agent := cfg.Agents.Producer()
	if !agent.Configured() || (lane != "research" && lane != "media") {
		return errors.New("episode lane requires a producer endpoint and research or media role")
	}
	node, err := requireNodeName()
	if err != nil {
		return err
	}
	role := lane + "-lane"
	var jobs sync.WaitGroup
	defer jobs.Wait()
	targets := cfg.Agents.Monitors()
	for _, target := range targets {
		startAgentStatusLoop(ctx, db, node, target, &jobs)
	}
	replay := lane == "research" && os.Getenv(modelusage.LegacyOutboxEnv) != ""
	if cfg.Agents.IndependentMonitors() {
		startUsageLoops(ctx, db, node, role, targets, replay, &jobs)
	}
	if lane == "research" {
		startDailySnapshotLoop(ctx, db, node, role, &jobs)
	}
	jobs.Go(func() {
		if err := serveBudget(ctx, db); err != nil && ctx.Err() == nil {
			log.Printf("episode budget server: %v", err)
		}
	})
	maintenanceReporter := newLoopReporter(db, node, role, "maintenance", time.Minute, false)
	workLoop := "research"
	if lane == "media" {
		workLoop = "media"
	}
	workReporter := newLoopReporter(db, node, role, workLoop, 5*time.Second, false)
	usageReporter := newLoopReporter(db, node, role, "usage", 5*time.Second, false)
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	var nextMaintenance time.Time
	for ctx.Err() == nil {
		if time.Now().After(nextMaintenance) {
			var cycleErr error
			if lane == "research" {
				_, err := db.Exec(ctx, queries.CompleteReleasedPlans)
				addCycleError(ctx, &cycleErr, "observe reader release", err)
				_, err = db.Exec(ctx, queries.InspectPlanInventory)
				addCycleError(ctx, &cycleErr, "inspect production scope", err)
				addCycleError(ctx, &cycleErr, "admit approved gaps", knowledge.AdmitEpisode(ctx, db))
			} else {
				addCycleError(ctx, &cycleErr, "acceptance", knowledge.AcceptPlannedEpisodes(ctx, db))
			}
			maintenanceReporter.record(ctx, cycleErr, nil)
			nextMaintenance = time.Now().Add(time.Minute)
		}
		var workErr error
		if lane == "research" {
			_, err := db.Exec(ctx, queries.ResumeBudgetWait)
			addCycleError(ctx, &workErr, "resume budget wait", err)
			addCycleError(ctx, &workErr, "draft episode plan", draftPlan(ctx, db, agent))
			addCycleError(ctx, &workErr, "episode configuration", prepareConfiguration(ctx, db, agent))
			_, err = db.Exec(ctx, queries.Configuration["ObserveLocalAcceptance"])
			addCycleError(ctx, &workErr, "observe local acceptance", err)
			addCycleError(ctx, &workErr, "research", knowledge.ResearchIfDue(ctx, db, agent, false))
		} else {
			addCycleError(ctx, &workErr, "media", knowledge.SyncMedia(ctx, db, agent))
		}
		workReporter.record(ctx, workErr, nil)
		if !cfg.Agents.IndependentMonitors() {
			var legacy agentclient.Target
			if len(targets) > 0 {
				legacy = targets[0]
			}
			reportLoop(ctx, usageReporter, "usage", syncLaneUsage(ctx, db, lane, legacy))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
	}
	return nil
}

func syncLaneUsage(ctx context.Context, db *pgxpool.Pool, lane string, target agentclient.Target) error {
	var pullErr error
	if target.Configured() {
		pullErr = modelusage.Pull(ctx, db, target)
	}
	// The two lanes share an archive. Only an opted-in research lane consumes its files.
	if lane == "research" && os.Getenv(modelusage.LegacyOutboxEnv) != "" {
		return errors.Join(pullErr, modelusage.ReplayConfigured(ctx, db))
	}
	return pullErr
}

// Each instance owns a serial polling loop and a separate cancellation budget.
func startUsageLoops(ctx context.Context, db *pgxpool.Pool, node, role string, targets []agentclient.Target, replay bool, jobs *sync.WaitGroup) {
	const period = 5 * time.Second
	start := func(loop, label string, collect func() error) {
		jobs.Go(func() {
			reporter := newLoopReporter(db, node, role, loop, period, false)
			for ctx.Err() == nil {
				reportLoop(ctx, reporter, label, collect())
				select {
				case <-ctx.Done():
					return
				case <-time.After(period):
				}
			}
		})
	}
	if replay {
		start("usage", "model receipt recovery", func() error {
			return modelusage.ReplayConfigured(ctx, db)
		})
	}
	for _, target := range targets {
		lane := string(target.Lane())
		start("usage/"+lane, "model usage "+lane, func() error {
			return modelusage.Pull(ctx, db, target)
		})
	}
}
