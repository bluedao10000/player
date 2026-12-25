package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"folio.local/apps/api/content/internal/config"
	"folio.local/apps/api/content/internal/repository/database"
	q "folio.local/apps/api/content/internal/repository/queries/companion"
	"folio.local/apps/api/content/internal/service/aiprovider"
	"folio.local/apps/api/content/internal/service/modelusage"
	"github.com/jackc/pgx/v5"
)

var expectedCompanionWorks = []string{"药屋少女的呢喃", "星际牛仔", "章鱼哔的原罪", "潮汐邮局", "火影忍者", "白帆港"}

func companionCommand(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: knowledge companion-packs plan|build|verify (--all-published | --work SLUG)")
	}
	mode := args[0]
	if mode != "plan" && mode != "build" && mode != "verify" {
		return fmt.Errorf("unknown companion-packs command %q", mode)
	}
	flags := flag.NewFlagSet("companion-packs "+mode, flag.ContinueOnError)
	all := flags.Bool("all-published", false, "include every published work")
	work := flags.String("work", "", "published work slug")
	concurrency := flags.Int("concurrency", 3, "maximum concurrent episode model requests (1–16)")
	resume := flags.Bool("resume", false, "reuse accepted offline checkpoints")
	cache := flags.String("cache-dir", "", "persist accepted packs in this directory")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if (*all == (*work != "")) || flags.NArg() != 0 || *concurrency < 1 || *concurrency > 16 {
		return errors.New("choose --all-published or --work SLUG, with --concurrency between 1 and 16")
	}
	dsn, _ := config.Database()
	if err := localCompanionDatabase(dsn); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(ctx, os.Interrupt)
	defer stop()
	var builder *packBuilder
	var model aiprovider.Client
	if mode == "build" {
		var err error
		model, err = aiprovider.CompanionConfig()
		if err != nil {
			return err
		}
		dir := *cache
		if dir == "" {
			archive, err := config.ArchiveDir()
			if err != nil {
				return err
			}
			dir = filepath.Join(archive, "companion-packs", packPromptVersion)
		}
		if err = os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		schemas, err := compilePackSchemas()
		if err != nil {
			return err
		}
		builder = &packBuilder{cacheDir: dir, resume: *resume, concurrency: *concurrency, schemas: schemas,
			modelName: model.CompanionIdentity()}
	}
	db, err := database.Open(ctx)
	if err != nil {
		return err
	}
	defer db.Close()
	if builder != nil {
		model.Purpose = "content"
		model.Record = func(ctx context.Context, e modelusage.Event) error {
			e.Subject = "companion-packs"
			return modelusage.Save(ctx, db, e)
		}
		slots := make(chan struct{}, *concurrency)
		builder.model = packStream(func(ctx context.Context, instructions, input string, delta func(string) error) error {
			select {
			case slots <- struct{}{}:
			case <-ctx.Done():
				return ctx.Err()
			}
			defer func() { <-slots }()
			return model.StreamOffline(ctx, instructions, input, delta)
		})
	}
	rows, err := db.Query(ctx, q.Inventory, *work)
	if err != nil {
		return err
	}
	works, err := pgx.CollectRows(rows, pgx.RowToStructByPos[packWork])
	if err != nil {
		return err
	}
	if *work != "" && len(works) == 0 {
		return fmt.Errorf("published work %q not found", *work)
	}
	encoder := json.NewEncoder(os.Stdout)
	runWork := func(w packWork) packReport {
		report := packReport{packWork: w, Members: []string{}}
		m, err := localPackSnapshot(ctx, db, w)
		for _, member := range m.Members {
			report.Members = append(report.Members, member.Chapter)
			if member.Episode == nil {
				report.Unnumbered = append(report.Unnumbered, member.Chapter)
			}
		}
		report.WorkOnly = len(m.Members) == 0
		report.InputDigest = m.Digest
		if err == nil {
			switch mode {
			case "build":
				public := defaultPublicSources()
				if err = public.enrich(ctx, &m); err == nil {
					worker := &packBuilder{model: builder.model, schemas: builder.schemas, modelName: builder.modelName, cacheDir: builder.cacheDir, resume: builder.resume, concurrency: builder.concurrency}
					err = worker.build(ctx, db, m, &report.packOutput)
				}
			case "verify":
				err = verifyPack(ctx, db, m, &report.packOutput)
			}
		}
		if err != nil {
			report.Error = err.Error()
		}
		return report
	}
	results := make(chan packReport, len(works))
	workers := 1
	if mode == "build" {
		workers = min(*concurrency, len(works))
	}
	if mode == "build" {
		priority := func(w packWork) int {
			for i, title := range expectedCompanionWorks {
				if strings.Contains(w.Title, title) || w.Origin == "original" && strings.Contains(w.Edition, title) {
					return i
				}
			}
			return len(expectedCompanionWorks)
		}
		slices.SortStableFunc(works, func(a, b packWork) int { return cmp.Compare(priority(a), priority(b)) })
	}
	queue := make(chan packWork, len(works))
	for _, w := range works {
		queue <- w
	}
	close(queue)
	var tasks sync.WaitGroup
	for range workers {
		tasks.Go(func() {
			for w := range queue {
				if ctx.Err() != nil {
					return
				}
				results <- runWork(w)
			}
		})
	}
	go func() { tasks.Wait(); close(results) }()
	failures := 0
	for report := range results {
		if report.Error != "" {
			failures++
		}
		if err = encoder.Encode(report); err != nil {
			stop()
			tasks.Wait()
			return err
		}
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if *all {
		mapped := map[string][]packWork{}
		missing := []string{}
		for _, title := range expectedCompanionWorks {
			for _, w := range works {
				if strings.Contains(w.Title, title) || w.Origin == "original" && strings.Contains(w.Edition, title) {
					mapped[title] = append(mapped[title], w)
				}
			}
			if len(mapped[title]) == 0 {
				missing = append(missing, title)
			}
		}
		if err = encoder.Encode(map[string]any{"published_works": len(works), "priority_title_matches": mapped, "missing_priority_titles": missing, "failed_works": failures}); err != nil {
			return err
		}
	}
	if failures != 0 {
		return fmt.Errorf("%d companion pack work(s) failed", failures)
	}
	return nil
}

type packReport struct {
	packWork
	Members     []string `json:"chapters"`
	Unnumbered  []string `json:"unnumbered,omitempty"`
	WorkOnly    bool     `json:"work_only"`
	InputDigest string   `json:"input_digest"`
	packOutput
	Error string `json:"error,omitempty"`
}

func localCompanionDatabase(dsn string) error {
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return errors.New("invalid DATABASE_URL")
	}
	hosts := []string{cfg.Host}
	for _, fallback := range cfg.Fallbacks {
		hosts = append(hosts, fallback.Host)
	}
	for _, host := range hosts {
		ip, _ := netip.ParseAddr(host)
		if !ip.IsLoopback() && host != "localhost" && host != "postgres" && !filepath.IsAbs(host) {
			return errors.New("companion-packs requires a local PostgreSQL or local Compose postgres service")
		}
	}
	return nil
}
