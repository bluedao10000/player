package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"time"

	"anime-agent/api/internal/repository/database"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/service/modelusage"
)

func companionMediaCommand(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: knowledge companion-media register|scan|step|revoke|cost")
	}
	db, err := database.Open(ctx)
	if err != nil {
		return err
	}
	defer db.Close()
	out := json.NewEncoder(os.Stdout)
	flags := flag.NewFlagSet("companion-media "+args[0], flag.ContinueOnError)
	switch args[0] {
	case "register":
		if err = flags.Parse(args[1:]); err != nil {
			return err
		}
		var input knowledge.CompanionMediaTarget
		decoder := json.NewDecoder(io.LimitReader(os.Stdin, 32<<10))
		decoder.DisallowUnknownFields()
		if err = decoder.Decode(&input); err != nil {
			return err
		}
		return knowledge.RegisterCompanionMedia(ctx, db, input)
	case "scan":
		var opts knowledge.CompanionScanOptions
		flags.StringVar(&opts.Work, "work", "", "limit to a published work")
		flags.StringVar(&opts.Target, "target", "", "limit to an exact catalog target")
		flags.StringVar(&opts.Batch, "batch", "", "optional accounting batch")
		flags.StringVar(&opts.Model, "model", os.Getenv("ARK_IMAGE_MODEL"), "frozen Ark model")
		flags.IntVar(&opts.MaxJobs, "max-jobs", 0, "daily global job ceiling")
		flags.Int64Var(&opts.MaxMicros, "max-micros", 0, "daily CNY micro-unit reservation ceiling")
		flags.BoolVar(&opts.DryRun, "dry-run", false, "inspect without admitting jobs")
		if err = flags.Parse(args[1:]); err != nil {
			return err
		}
		result, err := knowledge.ScanCompanionMedia(ctx, db, opts)
		if err != nil {
			return err
		}
		return out.Encode(result)
	case "step":
		slot := flags.Int("slot", 0, "exact companion slot")
		agent := flags.String("agent", "", "local media agent")
		if err = flags.Parse(args[1:]); err != nil {
			return err
		}
		u, err := url.Parse(*agent)
		if err != nil || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1") ||
			u.User != nil || u.Fragment != "" || u.RawQuery != "" || (u.Path != "" && u.Path != "/") {
			return errors.New("step requires a loopback HTTP agent")
		}
		if err = knowledge.SyncCompanionMediaSlot(ctx, db, *agent, *slot); err != nil {
			return err
		}
		return modelusage.Pull(ctx, db, *agent)
	case "revoke":
		slot := flags.Int("slot", 0, "slot of the published candidate")
		round := flags.Int("round", 0, "published candidate round")
		asset := flags.String("asset-id", "", "public asset SHA")
		if err = flags.Parse(args[1:]); err != nil {
			return err
		}
		return knowledge.RevokeCompanionMedia(ctx, db, *slot, *round, *asset)
	case "cost":
		batch := flags.String("batch", "", "batch name")
		from := flags.String("from", "", "observation window start, RFC3339")
		to := flags.String("to", "", "observation window end, RFC3339")
		environment := flags.String("environment", "production", "exposure environment")
		if err = flags.Parse(args[1:]); err != nil {
			return err
		}
		start, err := time.Parse(time.RFC3339, *from)
		if err != nil {
			return err
		}
		end, err := time.Parse(time.RFC3339, *to)
		if err != nil {
			return err
		}
		result, err := knowledge.CompanionMediaCost(ctx, db, *batch, start, end, *environment)
		if err != nil {
			return err
		}
		return out.Encode(result)
	default:
		return fmt.Errorf("unknown companion-media command %q", args[0])
	}
}
