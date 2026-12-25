package reader

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/companion"
	domain "folio.local/apps/api/internal/service/exploration"
	"github.com/jackc/pgx/v5"
)

type explorationExecutor struct {
	orchestrator domain.Orchestrator
	search       func(context.Context, string, string, string) ([]domain.Card, error)
}

func NewExplorationExecutor(model aiprovider.Client) TurnExecutor {
	return explorationExecutor{orchestrator: domain.Orchestrator{Model: model}, search: domain.SearchWeb}
}
func (e explorationExecutor) Execute(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
	job := turn.Job
	scope := job.frozenScope()
	position := domain.Position{Kind: job.ContextKind, Chapter: job.Chapter, Scene: job.Scene, Anchor: job.ReadingAnchor}
	var material domain.Context
	var previousMedia []ExplorationMedia
	start := time.Now()
	err := pgx.BeginTxFunc(ctx, turn.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := job.validateScope(ctx, tx); err != nil {
			return err
		}
		history, media, err := readExplorationHistory(ctx, tx, job.Run)
		if err != nil {
			return err
		}
		previousMedia = media
		if turn.guide != nil {
			material = turn.guide.material(job, position, history)
		} else {
			material, err = domain.ReadContext(ctx, tx, scope, job.PackSetID, position, job.Question, history)
			if err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx, q.Exploration["AskedQuestions"], job.Run).Scan(&material.AskedQuestions)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return TurnResult{ErrorCode: "scope_changed"}, domain.ErrScopeChanged
	}
	if err != nil {
		return TurnResult{}, err
	}
	log.Printf("companion run=%s pack_miss=%t queue_ms=%d context_ms=%d omitted_passages=%d", job.Run, material.PackMiss, start.Sub(job.CreatedAt).Milliseconds(), time.Since(start).Milliseconds(), material.OmittedPassages)
	if err := turn.Stage("understand"); err != nil {
		return TurnResult{}, err
	}
	if len(material.Sources) > 0 {
		cards := make([]domain.Card, 0, len(material.Sources))
		for _, ref := range material.Sources {
			cards = append(cards, ref.Card)
		}
		receipt, err := turn.BeginTool("get_context", "")
		if err != nil {
			return TurnResult{}, err
		}
		if err = turn.EndTool(receipt.ID, cards, "", "", nil); err != nil {
			return TurnResult{}, err
		}
	}
	tools := &explorationTurnTools{TurnExecution: turn, scope: scope, material: material, search: e.search, previousMedia: previousMedia, started: time.Now()}
	orchestrator := e.orchestrator
	orchestrator.Locale = job.ResponseLocale
	var canaryMatch *harnessCanaryMatch
	if model, ok := orchestrator.Model.(aiprovider.Client); ok {
		model.Subject = fmt.Sprintf("%s/%d", job.Run, job.Attempt)
		orchestrator.Model = model
		if match, ok := resolveHarnessCanary(harnessFamilyStoryQA, model.Model, job.SessionID); ok {
			canaryMatch = &match
			orchestrator.Model = harnessSuffixStreamModel{base: model, suffix: match.Suffix}
		}
	}
	result, err := orchestrator.Execute(ctx, job.Question, material, tools)
	if canaryMatch != nil {
		emitHarnessTurnLog(*canaryMatch, classifyHarnessOutcome(ctx, err, result.ErrorCode))
	}
	if errors.Is(err, domain.ErrScopeChanged) {
		result.ErrorCode = "scope_changed"
	}
	log.Printf("companion run=%s model_first_text_ms=%d done_ms=%d web_used=%t", job.Run, tools.firstTextMS, time.Since(start).Milliseconds(), tools.usedWeb)
	return result, err
}

func readExplorationHistory(ctx context.Context, db companion.Queryer, run string) ([]domain.HistoryEntry, []ExplorationMedia, error) {
	rows, err := db.Query(ctx, q.Exploration["History"], run)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var history []domain.HistoryEntry
	var media []ExplorationMedia
	for rows.Next() {
		var entry domain.HistoryEntry
		var raw json.RawMessage
		if err := rows.Scan(&entry.Question, &entry.Answer, &raw); err != nil {
			return nil, nil, err
		}
		history = append(history, entry)
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &media)
		}
	}
	return history, media, rows.Err()
}

type explorationTurnTools struct {
	*TurnExecution
	scope           domain.FrozenScope
	material        domain.Context
	search          func(context.Context, string, string, string) ([]domain.Card, error)
	previousMedia   []ExplorationMedia
	handledBindings int
	pendingMedia    []mediaLookup
	started         time.Time
	firstTextMS     int64
	firstVisible    bool
	usedWeb         bool
}

func (t *explorationTurnTools) EmitPreview(delta string, fromByte int) {
	if !t.firstVisible && strings.TrimSpace(delta) != "" {
		t.firstVisible = true
		t.firstTextMS = time.Since(t.started).Milliseconds()
	}
	t.TurnExecution.EmitPreview(delta, fromByte)
}
func (t *explorationTurnTools) Search(ctx context.Context, query string) ([]domain.Card, error) {
	t.usedWeb = true
	return t.search(ctx, t.material.Title, t.material.Edition, query)
}
func (job ExplorationJob) frozenScope() domain.FrozenScope {
	return domain.FrozenScope{Work: job.Work, Version: job.Version, Members: job.Members}
}

type mediaLookup struct {
	ctx    context.Context
	cancel context.CancelFunc
	result <-chan domain.MediaResult
}

func (t *explorationTurnTools) Publish(answer string, cards []domain.Card, update domain.CompanionUpdate) error {
	presentation := CompanionPresentation{FollowUps: update.FollowUps}
	for _, binding := range update.Bindings {
		presentation.Bindings = append(presentation.Bindings, AnswerBinding{binding.Paragraph, binding.CardIDs})
	}
	if err := t.TurnExecution.Publish(answer, cards, &presentation); err != nil {
		return err
	}
	if t.guide != nil {
		return nil
	}
	var paragraphs []string
	if t.handledBindings < len(update.Bindings) {
		paragraphs = answerParagraphs(answer)
	}
	for _, binding := range update.Bindings[t.handledBindings:] {
		if binding.Paragraph < 1 || binding.Paragraph > len(paragraphs) {
			continue
		}
		var refs []domain.Card
		for _, card := range cards {
			if slices.Contains(binding.CardIDs, card.ID) {
				refs = append(refs, card)
			}
		}
		if len(t.pendingMedia) >= 12 {
			log.Printf("companion run=%s media_paragraph=%d reason=binding_limit", t.Job.Run, binding.Paragraph)
			continue
		}
		input := domain.MediaInput{Scope: t.scope, Position: t.material.Position, Question: t.Job.Question,
			Text: paragraphs[binding.Paragraph-1], Paragraph: binding.Paragraph, Cards: refs,
			Base: t.material.Base}
		queued := time.Now()
		ctx, cancel := context.WithDeadline(t.ctx, queued.Add(domain.MediaDeadline))
		result := make(chan domain.MediaResult, 1)
		t.pendingMedia = append(t.pendingMedia, mediaLookup{ctx, cancel, result})
		go func() {
			items, err := domain.ResolveMedia(ctx, t.db, input)
			if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
				items = domain.MediaResult{Reasons: []string{"query_timeout"}}
			} else if err != nil {
				items = domain.MediaResult{Reasons: []string{"query_error"}}
			}
			log.Printf("companion run=%s client_turn=%s media_paragraph=%d media_ms=%d reasons=%v", t.Job.Run, t.Job.ClientID,
				input.Paragraph, time.Since(queued).Milliseconds(), items.Reasons)
			result <- items
		}()
	}
	t.handledBindings = len(update.Bindings)
	if !update.Final {
		return nil
	}
	var batches []domain.MediaResult
	for _, lookup := range t.pendingMedia {
		// Completed candidates survive their deadline while the last words stream.
		select {
		case items := <-lookup.result:
			batches = append(batches, items)
		default:
			select {
			case items := <-lookup.result:
				batches = append(batches, items)
			case <-lookup.ctx.Done():
			}
		}
		lookup.cancel()
	}
	presentation.Media = domain.PickMedia(t.Job.Question, batches, t.previousMedia)
	if len(presentation.Media) > 0 {
		if err := t.TurnExecution.PublishMedia(answer, cards, &presentation); err != nil {
			return err
		}
		for _, card := range presentation.Media {
			if card.Kind == "scene" && card.Art == nil {
				target := strings.Join([]string{card.Chapter, card.Scene, card.Block}, "/")
				go func() {
					ctx, cancel := context.WithTimeout(context.WithoutCancel(t.ctx), time.Second)
					defer cancel()
					if err := companion.RecordSceneGap(ctx, t.db, t.scope.Version, target); err != nil {
						log.Printf("companion run=%s media gap: %v", t.Job.Run, err)
					}
				}()
			}
		}
	}
	return nil
}
