package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"

	"folio.local/apps/agent/suggestions"
	"folio.local/apps/api/content/internal/config"
	"folio.local/apps/api/content/internal/repository/database"
	"folio.local/apps/api/content/internal/service/aiprovider"
	"folio.local/apps/api/content/internal/service/knowledge"
)

type stringListFlag []string

func (s *stringListFlag) String() string { return strings.Join(*s, ",") }
func (s *stringListFlag) Set(v string) error {
	v = strings.TrimSpace(v)
	if v != "" {
		*s = append(*s, v)
	}
	return nil
}

func chatSuggestionsCommand(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: knowledge chat-suggestions plan|build|moderate [flags]")
	}
	mode := args[0]
	dsn, _ := config.Database()
	if err := localCompanionDatabase(dsn); err != nil {
		return err
	}
	switch mode {
	case "plan":
		flags := flag.NewFlagSet("chat-suggestions plan", flag.ContinueOnError)
		all := flags.Bool("all-published", false, "include every published work")
		work := flags.String("work", "", "published work slug")
		market := flags.String("market", suggestions.DefaultMarket, "target market (cn)")
		locale := flags.String("locale", suggestions.DefaultLocale, "target locale (zh-CN)")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if (*all == (*work != "")) || flags.NArg() != 0 {
			return errors.New("choose --all-published or --work SLUG")
		}
		db, err := database.Open(ctx)
		if err != nil {
			return err
		}
		defer db.Close()
		plan, err := knowledge.PlanChatSuggestions(ctx, db, *work, *market, *locale)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(plan)

	case "build":
		flags := flag.NewFlagSet("chat-suggestions build", flag.ContinueOnError)
		all := flags.Bool("all-published", false, "include every published work")
		work := flags.String("work", "", "published work slug")
		market := flags.String("market", suggestions.DefaultMarket, "target market (cn)")
		locale := flags.String("locale", suggestions.DefaultLocale, "target locale (zh-CN)")
		dryRun := flags.Bool("dry-run", false, "plan coverage and cost without calling AI or writing DB")
		force := flags.Bool("force", false, "regenerate even when current digest already exists")
		concurrency := flags.Int("concurrency", 2, "concurrent model requests (1-8)")
		rateLimit := flags.String("rate-limit", "2", "maximum requests per second (0-50)")
		limit := flags.Int("limit", 0, "maximum items to process in this run (0 = unlimited)")
		resume := flags.String("resume", "", "checkpoint file path for resuming interrupted backfill")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if (*all == (*work != "")) || flags.NArg() != 0 || *concurrency < 1 || *concurrency > 8 {
			return errors.New("choose --all-published or --work SLUG, with --concurrency between 1 and 8")
		}
		rps, err := knowledge.ParseRateLimit(*rateLimit)
		if err != nil {
			return err
		}
		db, err := database.Open(ctx)
		if err != nil {
			return err
		}
		defer db.Close()
		var model suggestions.Model
		var modelName string
		if !*dryRun {
			client, err := aiprovider.CompanionConfig()
			if err != nil {
				return err
			}
			modelName = client.Model
			model = knowledge.NewOfflineSuggestionModel(db, client, "chat-suggestions-backfill")
		}
		summary, err := knowledge.BuildChatSuggestions(ctx, db, model, knowledge.ChatSuggestionBuildOptions{
			Work:            *work,
			Market:          *market,
			Locale:          *locale,
			DryRun:          *dryRun,
			Force:           *force,
			RateLimitPerSec: rps,
			Concurrency:     *concurrency,
			Limit:           *limit,
			CheckpointPath:  *resume,
			ModelName:       modelName,
		})
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(summary)

	case "moderate":
		flags := flag.NewFlagSet("chat-suggestions moderate", flag.ContinueOnError)
		work := flags.String("work", "", "published work slug")
		kind := flags.String("kind", "", "character_topics or scene_openers")
		target := flags.String("target", "", "character slug or chapter/scene/revision/identity key")
		market := flags.String("market", suggestions.DefaultMarket, "target market (cn)")
		locale := flags.String("locale", suggestions.DefaultLocale, "target locale (zh-CN)")
		disable := flags.Bool("disable", false, "disable suggestions for this target")
		enable := flags.Bool("enable", false, "re-enable suggestions for this target")
		clearPin := flags.Bool("clear-pin", false, "clear pinned suggestions")
		var pins stringListFlag
		flags.Var(&pins, "pin", "pinned suggestion text (repeatable)")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if *disable && *enable {
			return errors.New("cannot set both --disable and --enable")
		}
		var disabledPtr *bool
		if *disable {
			v := true
			disabledPtr = &v
		} else if *enable {
			v := false
			disabledPtr = &v
		}
		db, err := database.Open(ctx)
		if err != nil {
			return err
		}
		defer db.Close()
		rows, err := knowledge.ModerateChatSuggestions(ctx, db, knowledge.ChatSuggestionModeration{
			Market:   *market,
			Locale:   *locale,
			Kind:     suggestions.TaskKind(*kind),
			Work:     *work,
			Target:   *target,
			Disabled: disabledPtr,
			Pinned:   pins,
			SetPin:   *clearPin || len(pins) > 0,
		})
		if err != nil {
			return err
		}
		fmt.Printf("updated %d rows\n", rows)
		return nil

	default:
		return fmt.Errorf("unknown chat-suggestions command %q", mode)
	}
}
