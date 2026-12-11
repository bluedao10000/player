package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"anime-agent/api/internal/config"
	"anime-agent/api/internal/observability"
	"anime-agent/api/internal/repository/database"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/sync/internal/service/follow"
	"anime-agent/api/sync/internal/service/scheduler"
)

func main() {
	accept := flag.Bool("accept-scope", false, "validate and publish the selected episode scope once")
	research := flag.Bool("research", false, "process one due episode research topic and exit")
	once := flag.Bool("once", false, "probe enabled sources once and exit")
	source := flag.String("source", "", "collect from bangumi or bangumi-data, or run a named legacy catalog source")
	legacy := flag.Bool("legacy", false, "run the legacy catalog and production scheduler")
	subjects := flag.String("subject", "", "always fetch episodes for these comma-separated Bangumi subject IDs")
	refresh := flag.Bool("refresh", false, "with -once: revalidate and reconcile the current snapshot")
	correctedImage := flag.Int("resume-corrected-image", 0, "resume one candidate after correcting its reported input error")
	resumeImages := flag.String("resume-image-work", "", "requeue failed image provider requests for one work after upstream recovery")
	lane := flag.String("episode-lane", "", "run the research or media episode scheduler")
	flag.Parse()
	_, closeLog, err := observability.NewLogger("sync")
	if err != nil {
		log.Fatal(err)
	}
	defer closeLog()
	repair := *correctedImage != 0 || *resumeImages != "" || *accept
	runLegacy := *legacy || *research || *refresh || !follow.SupportsSource(*source)
	runCollection := !repair && !runLegacy && *lane == ""
	if *subjects != "" && (!runCollection || *source == "bangumi-data") {
		log.Fatal("-subject requires Bangumi collection")
	}
	var cfg config.Sync
	if *lane != "" || runLegacy && !repair {
		cfg, err = config.LoadSync(*lane, *once, *research)
		if err != nil {
			log.Fatal(err)
		}
	}
	if *refresh && !*once {
		log.Fatal("-refresh requires -once")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := database.Open(ctx)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	if *lane != "" {
		if err := scheduler.RunLane(ctx, db, *lane, cfg); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *correctedImage != 0 {
		if err := knowledge.ResumeCorrectedImage(ctx, db, *correctedImage); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *resumeImages != "" {
		count, err := knowledge.ResumeImageProviderFailures(ctx, db, *resumeImages)
		if err != nil {
			log.Fatal(err)
		}
		log.Printf("requeued %d image tasks for %s", count, *resumeImages)
		return
	}
	if *accept {
		if err := knowledge.AcceptEpisodeScope(ctx, db); err != nil {
			log.Fatal(err)
		}
		if err := knowledge.AcceptThirdEpisode(ctx, db); err != nil {
			log.Fatal(err)
		}
		return
	}
	if runCollection {
		err = follow.Run(ctx, db, follow.Options{Once: *once, Source: *source, Subjects: *subjects})
	} else {
		err = scheduler.Run(ctx, db, cfg, scheduler.Options{Once: *once, Research: *research, Refresh: *refresh, Source: *source})
	}
	if err != nil {
		log.Fatal(err)
	}
}
