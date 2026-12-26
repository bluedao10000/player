package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"os/user"
	"strconv"
	"syscall"
	"time"

	"folio.local/apps/api/content/internal/config"
	catalog "folio.local/apps/api/content/internal/model/knowledge"
	"folio.local/apps/api/content/internal/repository/database"
	queries "folio.local/apps/api/content/internal/repository/queries/knowledge"
	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/service/modelusage"
)

const usage = `knowledge migrate
knowledge source-import SOURCE [--refresh]
knowledge image-resume WORK | image-resume-corrected CANDIDATE
knowledge episode-accept-legacy
knowledge quality|review|rebuild|diff|project|usage-import|companion-packs|companion-media|chat-suggestions
knowledge episode-register|episode-source-rule-attach|episode-capture-claim|episode-plan-load
knowledge episode-evidence-due|episode-evidence-import|episode-inventory-import
knowledge story-sources|story-propose|story-verify|story-reject|story-publish`

func main() {
	if len(os.Args) < 2 {
		log.Fatal(usage)
	}
	if os.Args[1] == "--help" || os.Args[1] == "-h" || os.Args[1] == "help" {
		fmt.Println(usage)
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if os.Args[1] == "companion-packs" {
		if err := companionCommand(ctx, os.Args[2:]); err != nil && err != flag.ErrHelp {
			log.Fatal(err)
		}
		return
	}
	if os.Args[1] == "companion-media" {
		if err := companionMediaCommand(ctx, os.Args[2:]); err != nil && err != flag.ErrHelp {
			log.Fatal(err)
		}
		return
	}
	if os.Args[1] == "chat-suggestions" {
		if err := chatSuggestionsCommand(ctx, os.Args[2:]); err != nil && err != flag.ErrHelp {
			log.Fatal(err)
		}
		return
	}
	if os.Args[1] == "migrate" {
		if len(os.Args) != 2 {
			log.Fatal("usage: knowledge migrate")
		}
		if _, verifyOnly := config.Database(); verifyOnly {
			log.Fatal("migration requires KNOWLEDGE_VERIFY_SCHEMA_ONLY=false")
		}
		migrationCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		db, err := database.Open(migrationCtx)
		if err != nil {
			log.Fatal(err)
		}
		db.Close()
		return
	}
	db, err := database.Open(ctx)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	switch os.Args[1] {
	case "source-import":
		args := os.Args[2:]
		if len(args) == 0 || len(args) > 2 || args[0] == "" || len(args) == 2 && args[1] != "--refresh" {
			log.Fatal("usage: knowledge source-import SOURCE [--refresh]")
		}
		err = knowledge.Sweep(ctx, db, args[0], true, len(args) == 2)
	case "image-resume":
		if len(os.Args) != 3 {
			log.Fatal("usage: knowledge image-resume WORK")
		}
		count, resumeErr := knowledge.ResumeImageProviderFailures(ctx, db, os.Args[2])
		err = resumeErr
		if err == nil {
			fmt.Println(count)
		}
	case "image-resume-corrected":
		if len(os.Args) != 3 {
			log.Fatal("usage: knowledge image-resume-corrected CANDIDATE")
		}
		candidate, parseErr := strconv.Atoi(os.Args[2])
		if parseErr != nil || candidate < 1 {
			log.Fatal("candidate must be a positive integer")
		}
		err = knowledge.ResumeCorrectedImage(ctx, db, candidate)
	case "episode-accept-legacy":
		if len(os.Args) != 2 {
			log.Fatal("usage: knowledge episode-accept-legacy")
		}
		if err = knowledge.AcceptEpisodeScope(ctx, db); err == nil {
			err = knowledge.AcceptThirdEpisode(ctx, db)
		}
	case "story-sources", "story-propose", "story-verify", "story-reject", "story-publish":
		err = storyCommand(ctx, db, os.Args[1:])
	case "episode-register":
		err = knowledge.RegisterProductionPlan(ctx, db, os.Stdin)
	case "episode-source-rule-attach":
		if len(os.Args) != 3 {
			log.Fatal("usage: knowledge episode-source-rule-attach WORLD < verified-rule.json")
		}
		var attached int64
		attached, err = knowledge.AttachEpisodeSourceBundle(ctx, db, os.Args[2], os.Stdin)
		if err == nil {
			fmt.Println(attached)
		}
	case "episode-capture-claim":
		err = knowledge.ClaimCapture(ctx, db, os.Stdout)
	case "episode-plan-load":
		err = knowledge.LoadEpisodePlans(ctx, db)
	case "episode-evidence-due":
		rows, e := db.Query(ctx, queries.ListEvidenceDue)
		if e != nil {
			log.Fatal(e)
		}
		for rows.Next() {
			var world string
			var episode int
			if e = rows.Scan(&world, &episode); e != nil {
				log.Fatal(e)
			}
			fmt.Println(world, episode)
		}
		err = rows.Err()
		rows.Close()
	case "episode-evidence-import":
		err = knowledge.ImportEpisodeCapture(ctx, db, os.Stdin)
	case "episode-inventory-import":
		var snapshot struct {
			Checked string
			Works   json.RawMessage
		}
		if err = json.NewDecoder(os.Stdin).Decode(&snapshot); err == nil {
			_, err = db.Exec(ctx, queries.ImportInventory, snapshot.Checked, snapshot.Works)
		}
	case "usage-import":
		f := flag.NewFlagSet("usage-import", flag.ExitOnError)
		dir := f.String("dir", "", "model usage outbox directory")
		f.Parse(os.Args[2:])
		if *dir == "" {
			log.Fatal("--dir required")
		}
		err = modelusage.Replay(ctx, db, *dir)
	case "quality", "rebuild", "diff", "project":
		f := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
		source := f.String("source", "all", "source name")
		work := f.String("work-id", "", "canonical UUID")
		version := f.String("version", "", "archived version (default current)")
		old := f.String("from", "", "prior version")
		next := f.String("to", "", "next version")
		key := f.String("record", "", "source record key")
		f.Parse(os.Args[2:])
		if os.Args[1] == "diff" {
			v, e := knowledge.DiffSnapshots(ctx, db, *source, *old, *next, *key)
			if e != nil {
				log.Fatal(e)
			}
			if e = json.NewEncoder(os.Stdout).Encode(v); e != nil {
				log.Fatal(e)
			}
			return
		}
		if os.Args[1] == "project" {
			if e := knowledge.Reproject(ctx, db, *source); e != nil {
				log.Fatal(e)
			}
			return
		}
		if os.Args[1] == "quality" {
			r, e := knowledge.Quality(ctx, db, *source, *work)
			err = e
			if e == nil {
				fmt.Println(string(r))
			}
		} else {
			err = knowledge.Rebuild(ctx, db, *source, *version)
		}
	case "review":
		if len(os.Args) < 3 {
			log.Fatal("review list | approve ID REASON")
		}
		switch os.Args[2] {
		case "list":
			var v string
			err = db.QueryRow(ctx, queries.ListReviewCandidates).Scan(&v)
			if err == nil {
				fmt.Println(v)
			}
		case "approve":
			if len(os.Args) != 5 {
				log.Fatal("review approve ID 'reason'")
			}
			id, e := strconv.ParseInt(os.Args[3], 10, 64)
			if e != nil {
				log.Fatal(e)
			}
			u, e := user.Current()
			if e != nil {
				log.Fatal(e)
			}
			err = knowledge.Decide(ctx, db, catalog.Decision{Action: "approve", Candidate: id, Reason: os.Args[4]}, u.Username, "local-cli")
		default:
			log.Fatal("unknown review command")
		}
	default:
		log.Fatal("unknown command")
	}
	if err != nil {
		log.Fatal(err)
	}
}
