package reader

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	domain "folio.local/apps/api/global/internal/service/exploration"
	"folio.local/apps/api/internal/service/aiprovider"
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
	start := time.Now()
	err := pgx.BeginTxFunc(ctx, turn.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := job.validateScope(ctx, tx); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, q.Exploration["History"], job.Run)
		if err != nil {
			return err
		}
		history, err := pgx.CollectRows(rows, pgx.RowToStructByPos[domain.HistoryEntry])
		if err != nil {
			return err
		}
		material, err = domain.ReadContext(ctx, tx, scope, job.PackSetID, position, job.Question, history, job.AllowSpoilers)
		if err != nil {
			return err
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
	tools := &explorationTurnTools{TurnExecution: turn, scope: scope, material: material, search: e.search, started: time.Now()}
	orchestrator := e.orchestrator
	orchestrator.Locale = job.ResponseLocale
	if model, ok := orchestrator.Model.(aiprovider.Client); ok {
		model.Subject = fmt.Sprintf("%s/%d", job.Run, job.Attempt)
		orchestrator.Model = model
	}
	result, err := orchestrator.Execute(ctx, job.Question, job.AllowSpoilers, material, tools)
	if errors.Is(err, domain.ErrScopeChanged) {
		result.ErrorCode = "scope_changed"
	}
	log.Printf("companion run=%s model_first_text_ms=%d done_ms=%d web_used=%t", job.Run, tools.firstTextMS, time.Since(start).Milliseconds(), tools.usedWeb)
	return result, err
}

type explorationTurnTools struct {
	*TurnExecution
	scope           domain.FrozenScope
	material        domain.Context
	search          func(context.Context, string, string, string) ([]domain.Card, error)
	media           []ExplorationMedia
	handledBindings int
	pendingMedia    []<-chan []ExplorationMedia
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
func (t *explorationTurnTools) Publish(answer string, cards []domain.Card, update domain.CompanionUpdate) error {
	presentation := CompanionPresentation{FollowUps: update.FollowUps}
	for _, binding := range update.Bindings {
		presentation.Bindings = append(presentation.Bindings, AnswerBinding{binding.Paragraph, binding.CardIDs})
	}
	t.collectMedia(false)
	presentation.Media = t.media
	if err := t.TurnExecution.Publish(answer, cards, &presentation); err != nil {
		return err
	}
	for _, binding := range update.Bindings[t.handledBindings:] {
		if len(t.media) == 3 || len(t.pendingMedia) == 6 {
			break
		}
		var refs []domain.Card
		for _, card := range cards {
			if slices.Contains(binding.CardIDs, card.ID) {
				refs = append(refs, card)
			}
		}
		result := make(chan []ExplorationMedia, 1)
		t.pendingMedia = append(t.pendingMedia, result)
		go func(paragraph int, refs []domain.Card) {
			ctx, cancel := context.WithTimeout(t.ctx, 180*time.Millisecond)
			defer cancel()
			items, err := domain.ResolveMedia(ctx, t.db, t.scope, refs, paragraph)
			if err != nil {
				items = nil
			}
			result <- items
		}(binding.Paragraph, refs)
	}
	t.handledBindings = len(update.Bindings)
	if update.Final {
		before := len(t.media)
		t.collectMedia(true)
		if len(t.media) > before {
			presentation.Media = t.media
			return t.TurnExecution.Publish(answer, cards, &presentation)
		}
	}
	return nil
}

// Combine ready asset lookups in paragraph order. Text checkpoints never wait
// on an asset query. The final snapshot can collect in-flight lookups under
// the same short deadline after all visible text and follow-ups are durable.
func (t *explorationTurnTools) collectMedia(final bool) {
	for len(t.pendingMedia) > 0 && len(t.media) < 3 {
		var items []ExplorationMedia
		select {
		case items = <-t.pendingMedia[0]:
		default:
			if !final {
				return
			}
			select {
			case items = <-t.pendingMedia[0]:
			case <-t.ctx.Done():
				return
			}
		}
		t.pendingMedia = t.pendingMedia[1:]
		for _, item := range items {
			if !slices.ContainsFunc(t.media, func(other ExplorationMedia) bool { return item.ID == other.ID }) {
				t.media = append(t.media, item)
				if len(t.media) == 3 {
					break
				}
			}
		}
	}
}
