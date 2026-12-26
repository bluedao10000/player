package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/agent/suggestions"
	q "folio.local/apps/api/content/internal/repository/queries/knowledge"
	"folio.local/apps/api/content/internal/service/aiprovider"
	"folio.local/apps/api/content/internal/service/modelusage"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Estimated average USD cost per suggestion model call for dry-run budgeting.
const estimatedSuggestionCallUSD = 0.0004

type ChatSuggestionTask struct {
	Kind          suggestions.TaskKind `json:"kind"`
	Market        string               `json:"market"`
	Locale        string               `json:"locale"`
	Work          string               `json:"work"`
	TargetKey     string               `json:"targetKey"`
	ContentDigest string               `json:"contentDigest"`
	PolicyVersion string               `json:"policyVersion"`
	Cached        bool                 `json:"cached"`
	MissingReason string               `json:"missingReason,omitempty"`
	Character     *suggestions.CharacterInput
	Scene         *suggestions.SceneOpenerInput
}

type ChatSuggestionPlan struct {
	Market                  string         `json:"market"`
	Locale                  string         `json:"locale"`
	PolicyVersion           string         `json:"policyVersion"`
	WorkFilter              string         `json:"workFilter,omitempty"`
	CharactersTotal         int            `json:"charactersTotal"`
	CharactersCached        int            `json:"charactersCached"`
	CharactersReady         int            `json:"charactersReady"`
	CharactersMissing       int            `json:"charactersMissing"`
	CharacterMissingReasons map[string]int `json:"characterMissingReasons,omitempty"`
	ScenesTotal             int            `json:"scenesTotal"`
	ScenesCached            int            `json:"scenesCached"`
	ScenesReady             int            `json:"scenesReady"`
	ScenesMissing           int            `json:"scenesMissing"`
	SceneMissingReasons     map[string]int `json:"sceneMissingReasons,omitempty"`
	EstimatedModelCalls     int            `json:"estimatedModelCalls"`
	EstimatedCostUSD        float64        `json:"estimatedCostUSD"`
	Tasks                   []ChatSuggestionTask `json:"-"`
}

type ChatSuggestionBuildOptions struct {
	Work           string
	Market         string
	Locale         string
	DryRun         bool
	Force          bool
	RateLimitPerSec float64
	Concurrency    int
	Limit          int
	CheckpointPath string
	ModelName      string
}

type ChatSuggestionBuildSummary struct {
	Plan           ChatSuggestionPlan `json:"plan"`
	DryRun         bool               `json:"dryRun"`
	Generated      int                `json:"generated"`
	EmptyAccepted  int                `json:"emptyAccepted"`
	SkippedCached  int                `json:"skippedCached"`
	SkippedMissing int                `json:"skippedMissing"`
	SkippedResume  int                `json:"skippedResume"`
	Failed         int                `json:"failed"`
	ModelCalls     int64              `json:"modelCalls"`
	CheckpointPath string             `json:"checkpointPath,omitempty"`
}

type ChatSuggestionModeration struct {
	Market   string
	Locale   string
	Kind     suggestions.TaskKind
	Work     string
	Target   string
	Disabled *bool
	Pinned   []string
	SetPin   bool
}

var asyncSuggestionSlots = make(chan struct{}, 2)

// ScheduleChatSuggestions triggers non-blocking asynchronous generation for a
// newly published work when CHAT_SUGGESTIONS_AUTO_GENERATE=true. Failures are
// logged and never block or fail content publication.
func ScheduleChatSuggestions(db *pgxpool.Pool, work string) {
	if db == nil || strings.TrimSpace(work) == "" {
		return
	}
	if !strings.EqualFold(strings.TrimSpace(os.Getenv("CHAT_SUGGESTIONS_AUTO_GENERATE")), "true") {
		return
	}
	select {
	case asyncSuggestionSlots <- struct{}{}:
	default:
		return
	}
	go func() {
		defer func() { <-asyncSuggestionSlots }()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		client, err := aiprovider.CompanionConfig()
		if err != nil {
			log.Printf("chat suggestions async skipped for %s: %v", work, err)
			return
		}
		model := newSuggestionModel(db, client, "chat-suggestions-publish/"+work)
		_, err = BuildChatSuggestions(ctx, db, model, ChatSuggestionBuildOptions{
			Work:            work,
			Market:          suggestions.DefaultMarket,
			Locale:          suggestions.DefaultLocale,
			Concurrency:     2,
			RateLimitPerSec: 2,
			ModelName:       client.Model,
		})
		if err != nil {
			log.Printf("chat suggestions async failed for %s: %v", work, err)
		}
	}()
}

// NewOfflineSuggestionModel wraps aiprovider.Client for offline/batch suggestion generation.
func NewOfflineSuggestionModel(db *pgxpool.Pool, client aiprovider.Client, subject string) suggestions.Model {
	return newSuggestionModel(db, client, subject)
}

func newSuggestionModel(db *pgxpool.Pool, client aiprovider.Client, subject string) suggestions.Model {
	client.Purpose = "content"
	client.Subject = subject
	if db != nil {
		client.Record = func(ctx context.Context, event modelusage.Event) error {
			return modelusage.Save(ctx, db, event)
		}
	}
	return suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		var out strings.Builder
		err := client.StreamOffline(ctx, instructions, prompt, func(delta string) error {
			if out.Len()+len(delta) > 16384 {
				return errors.New("suggestion output too large")
			}
			_, werr := out.WriteString(delta)
			return werr
		})
		return out.String(), err
	})
}

// PlanChatSuggestions inspects published characters (both content snapshots and legacy
// catalog tables) and published CN roleplay scenes, reporting coverage statistics and
// explicit missing-material reasons without calling any AI model.
func PlanChatSuggestions(ctx context.Context, db *pgxpool.Pool, workFilter, market, locale string) (ChatSuggestionPlan, error) {
	if strings.TrimSpace(market) == "" {
		market = suggestions.DefaultMarket
	}
	if strings.TrimSpace(locale) == "" {
		locale = suggestions.DefaultLocale
	}
	plan := ChatSuggestionPlan{
		Market:                  market,
		Locale:                  locale,
		PolicyVersion:           suggestions.PolicyVersion,
		WorkFilter:              strings.TrimSpace(workFilter),
		CharacterMissingReasons: map[string]int{},
		SceneMissingReasons:     map[string]int{},
	}

	seenChars := map[string]bool{}
	addChar := func(work, slug string, body []byte) error {
		key := work + "/" + slug
		if seenChars[key] {
			return nil
		}
		seenChars[key] = true
		plan.CharactersTotal++
		in, ok := suggestions.CharacterInputFromJSON(body)
		if !ok {
			plan.CharactersMissing++
			plan.CharacterMissingReasons["invalid_character_json"]++
			return nil
		}
		in.Market = market
		in.Locale = locale
		_, missing := suggestions.CharacterMaterials(in)
		digest := in.Digest()
		if missing != "" {
			plan.CharactersMissing++
			plan.CharacterMissingReasons[missing]++
			plan.Tasks = append(plan.Tasks, ChatSuggestionTask{
				Kind:          suggestions.TaskCharacterTopics,
				Market:        market,
				Locale:        locale,
				Work:          work,
				TargetKey:     slug,
				ContentDigest: digest,
				PolicyVersion: suggestions.PolicyVersion,
				MissingReason: missing,
				Character:     &in,
			})
			return nil
		}
		var cached bool
		if err := db.QueryRow(ctx, q.HasChatSuggestions,
			market, locale, string(suggestions.TaskCharacterTopics), work, slug, digest, suggestions.PolicyVersion,
		).Scan(&cached); err != nil {
			return err
		}
		if cached {
			plan.CharactersCached++
		} else {
			plan.CharactersReady++
		}
		plan.Tasks = append(plan.Tasks, ChatSuggestionTask{
			Kind:          suggestions.TaskCharacterTopics,
			Market:        market,
			Locale:        locale,
			Work:          work,
			TargetKey:     slug,
			ContentDigest: digest,
			PolicyVersion: suggestions.PolicyVersion,
			Cached:        cached,
			Character:     &in,
		})
		return nil
	}

	// 1. Published content characters (knowledge_content_pages)
	rows, err := db.Query(ctx, q.ListPublishedContentCharacters, plan.WorkFilter)
	if err != nil {
		return plan, err
	}
	for rows.Next() {
		var work, slug string
		var body []byte
		if err := rows.Scan(&work, &slug, &body); err != nil {
			rows.Close()
			return plan, err
		}
		if err := addChar(work, slug, body); err != nil {
			rows.Close()
			return plan, err
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return plan, err
	}
	rows.Close()

	// 2. Legacy published characters (editor_raw_person) for works not in knowledge_content_publications
	legacyRows, err := db.Query(ctx, q.ListLegacyCharacters, plan.WorkFilter)
	if err != nil {
		return plan, err
	}
	for legacyRows.Next() {
		var work, slug string
		var body []byte
		if err := legacyRows.Scan(&work, &slug, &body); err != nil {
			legacyRows.Close()
			return plan, err
		}
		if err := addChar(work, slug, body); err != nil {
			legacyRows.Close()
			return plan, err
		}
	}
	if err := legacyRows.Err(); err != nil {
		legacyRows.Close()
		return plan, err
	}
	legacyRows.Close()

	// 3. Published roleplay scenes (knowledge_content_pages roleplay/%)
	rpRows, err := db.Query(ctx, q.ListPublishedContentRoleplay, plan.WorkFilter)
	if err != nil {
		return plan, err
	}
	for rpRows.Next() {
		var work, chapter string
		var body []byte
		if err := rpRows.Scan(&work, &chapter, &body); err != nil {
			rpRows.Close()
			return plan, err
		}
		var pub roleplay.Publication
		if err := json.Unmarshal(body, &pub); err != nil || pub.Revision < 1 {
			continue
		}
		if market == "cn" && pub.Regions["cn"].IsZero() && pub.Regions["jp"].IsZero() {
			continue
		}
		if pub.Work == "" {
			pub.Work = work
		}
		if pub.Chapter == "" {
			pub.Chapter = chapter
		}
		for _, scene := range pub.Scenes {
			plan.ScenesTotal++
			in := suggestions.SceneOpenerInputFromScene(pub, scene, locale)
			in.Market = market
			_, missing := suggestions.SceneOpenerMaterials(in)
			targetKey := in.TargetKey()
			digest := in.Digest()
			if missing != "" {
				plan.ScenesMissing++
				plan.SceneMissingReasons[missing]++
				plan.Tasks = append(plan.Tasks, ChatSuggestionTask{
					Kind:          suggestions.TaskSceneOpeners,
					Market:        market,
					Locale:        locale,
					Work:          pub.Work,
					TargetKey:     targetKey,
					ContentDigest: digest,
					PolicyVersion: suggestions.PolicyVersion,
					MissingReason: missing,
					Scene:         &in,
				})
				continue
			}
			var cached bool
			if err := db.QueryRow(ctx, q.HasChatSuggestions,
				market, locale, string(suggestions.TaskSceneOpeners), pub.Work, targetKey, digest, suggestions.PolicyVersion,
			).Scan(&cached); err != nil {
				rpRows.Close()
				return plan, err
			}
			if cached {
				plan.ScenesCached++
			} else {
				plan.ScenesReady++
			}
			plan.Tasks = append(plan.Tasks, ChatSuggestionTask{
				Kind:          suggestions.TaskSceneOpeners,
				Market:        market,
				Locale:        locale,
				Work:          pub.Work,
				TargetKey:     targetKey,
				ContentDigest: digest,
				PolicyVersion: suggestions.PolicyVersion,
				Cached:        cached,
				Scene:         &in,
			})
		}
	}
	if err := rpRows.Err(); err != nil {
		rpRows.Close()
		return plan, err
	}
	rpRows.Close()

	if len(plan.CharacterMissingReasons) == 0 {
		plan.CharacterMissingReasons = nil
	}
	if len(plan.SceneMissingReasons) == 0 {
		plan.SceneMissingReasons = nil
	}
	plan.EstimatedModelCalls = plan.CharactersReady + plan.ScenesReady
	plan.EstimatedCostUSD = float64(plan.EstimatedModelCalls) * estimatedSuggestionCallUSD
	return plan, nil
}

// BuildChatSuggestions executes idempotent, rate-limited, resumable suggestion backfill.
// When DryRun is true, no model calls and no DB writes are performed.
func BuildChatSuggestions(ctx context.Context, db *pgxpool.Pool, model suggestions.Model, opts ChatSuggestionBuildOptions) (ChatSuggestionBuildSummary, error) {
	if opts.Concurrency < 1 {
		opts.Concurrency = 2
	}
	if opts.Concurrency > 8 {
		opts.Concurrency = 8
	}
	plan, err := PlanChatSuggestions(ctx, db, opts.Work, opts.Market, opts.Locale)
	if err != nil {
		return ChatSuggestionBuildSummary{}, err
	}
	summary := ChatSuggestionBuildSummary{
		Plan:           plan,
		DryRun:         opts.DryRun,
		CheckpointPath: opts.CheckpointPath,
	}
	if opts.DryRun {
		summary.SkippedCached = plan.CharactersCached + plan.ScenesCached
		summary.SkippedMissing = plan.CharactersMissing + plan.ScenesMissing
		return summary, nil
	}
	if model == nil {
		return summary, errors.New("suggestions model required for non-dry-run build")
	}

	completed := loadCheckpoint(opts.CheckpointPath)
	var mu sync.Mutex
	var calls atomic.Int64

	var queue []ChatSuggestionTask
	for _, task := range plan.Tasks {
		key := checkpointKey(task)
		if task.MissingReason != "" {
			summary.SkippedMissing++
			continue
		}
		if !opts.Force && task.Cached {
			summary.SkippedCached++
			continue
		}
		if !opts.Force && completed[key] {
			summary.SkippedResume++
			continue
		}
		queue = append(queue, task)
		if opts.Limit > 0 && len(queue) >= opts.Limit {
			break
		}
	}

	var limiter <-chan time.Time
	var ticker *time.Ticker
	if opts.RateLimitPerSec > 0 {
		interval := time.Duration(float64(time.Second) / opts.RateLimitPerSec)
		if interval < 10*time.Millisecond {
			interval = 10 * time.Millisecond
		}
		ticker = time.NewTicker(interval)
		defer ticker.Stop()
		limiter = ticker.C
	}

	jobs := make(chan ChatSuggestionTask)
	var wg sync.WaitGroup
	for range opts.Concurrency {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for task := range jobs {
				if limiter != nil {
					select {
					case <-limiter:
					case <-ctx.Done():
						return
					}
				}
				var res suggestions.Result
				var genErr error
				switch task.Kind {
				case suggestions.TaskCharacterTopics:
					calls.Add(1)
					res, genErr = suggestions.GenerateCharacterTopics(ctx, model, *task.Character)
				case suggestions.TaskSceneOpeners:
					calls.Add(1)
					res, genErr = suggestions.GenerateSceneOpeners(ctx, model, *task.Scene)
				default:
					continue
				}
				if genErr != nil {
					mu.Lock()
					summary.Failed++
					mu.Unlock()
					continue
				}
				suggJSON, _ := json.Marshal(res.Suggestions)
				metaJSON, _ := json.Marshal(map[string]any{
					"rawCount":       res.RawCount,
					"droppedReasons": res.DroppedReasons,
				})
				if _, err := db.Exec(ctx, q.UpsertContentChatSuggestions,
					task.Market, task.Locale, string(task.Kind), task.Work, task.TargetKey,
					task.ContentDigest, task.PolicyVersion, suggJSON, res.MissingReason, opts.ModelName, metaJSON,
				); err != nil {
					mu.Lock()
					summary.Failed++
					mu.Unlock()
					continue
				}
				mu.Lock()
				if len(res.Suggestions) == 0 {
					summary.EmptyAccepted++
				} else {
					summary.Generated++
				}
				completed[checkpointKey(task)] = true
				if opts.CheckpointPath != "" {
					_ = saveCheckpoint(opts.CheckpointPath, completed)
				}
				mu.Unlock()
			}
		}()
	}

	for _, task := range queue {
		select {
		case jobs <- task:
		case <-ctx.Done():
			break
		}
	}
	close(jobs)
	wg.Wait()
	summary.ModelCalls = calls.Load()
	return summary, ctx.Err()
}

// ModerateChatSuggestions provides ops disable/enable and pin controls on derived
// chat suggestions without republishing chapters or mutating reader sessions.
func ModerateChatSuggestions(ctx context.Context, db *pgxpool.Pool, mod ChatSuggestionModeration) (int64, error) {
	if mod.Kind != suggestions.TaskCharacterTopics && mod.Kind != suggestions.TaskSceneOpeners {
		return 0, fmt.Errorf("invalid kind %q", mod.Kind)
	}
	if strings.TrimSpace(mod.Work) == "" || strings.TrimSpace(mod.Target) == "" {
		return 0, errors.New("work and target are required")
	}
	market := mod.Market
	if market == "" {
		market = suggestions.DefaultMarket
	}
	locale := mod.Locale
	if locale == "" {
		locale = suggestions.DefaultLocale
	}
	var pinnedParam any
	if mod.SetPin {
		clean := suggestions.MergePublicSuggestions(mod.Pinned, nil, mod.Kind.MaxItems())
		if clean == nil {
			clean = []string{}
		}
		raw, err := json.Marshal(clean)
		if err != nil {
			return 0, err
		}
		pinnedParam = raw
	}
	tag, err := db.Exec(ctx, q.ModerateChatSuggestions,
		market, locale, string(mod.Kind), mod.Work, mod.Target, mod.Disabled, pinnedParam, suggestions.PolicyVersion,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func checkpointKey(task ChatSuggestionTask) string {
	return strings.Join([]string{task.Market, task.Locale, string(task.Kind), task.Work, task.TargetKey, task.ContentDigest, task.PolicyVersion}, "|")
}

func loadCheckpoint(path string) map[string]bool {
	out := map[string]bool{}
	if strings.TrimSpace(path) == "" {
		return out
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	var keys []string
	if json.Unmarshal(raw, &keys) == nil {
		for _, k := range keys {
			out[k] = true
		}
	}
	return out
}

func saveCheckpoint(path string, completed map[string]bool) error {
	keys := make([]string, 0, len(completed))
	for k := range completed {
		keys = append(keys, k)
	}
	raw, err := json.MarshalIndent(keys, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0600)
}

// ParseRateLimit validates positive float rate limits for CLI flags.
func ParseRateLimit(raw string) (float64, error) {
	v, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || v < 0 || v > 50 {
		return 0, errors.New("rate-limit must be between 0 and 50 req/sec")
	}
	return v, nil
}
