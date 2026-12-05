package reader

import (
	"context"
	"errors"
	"fmt"
	"slices"

	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/service/aiprovider"
	domain "anime-agent/api/internal/service/exploration"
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
	tools := &explorationTurnTools{TurnExecution: turn, search: e.search}
	return e.orchestrator.Execute(ctx, job.Question, job.AllowSpoilers, fmt.Sprintf("%s/%d", job.Run, job.Attempt), tools)
}

type explorationTurnTools struct {
	*TurnExecution
	search          func(context.Context, string, string, string) ([]domain.Card, error)
	media           []ExplorationMedia
	mediaCards      []string
	mediaParagraphs int
	history         []domain.HistoryEntry
}

func (t *explorationTurnTools) Lookup(ctx context.Context, tool, query string) ([]domain.Card, error) {
	job := t.Job
	chapters := make([]string, 0, len(job.Members))
	for _, member := range job.Members {
		chapters = append(chapters, member.Chapter)
	}
	// A missing legacy xmin snapshot deliberately sees no story assertions.
	snapshot := "1:1:"
	if job.StorySnapshot != nil {
		snapshot = *job.StorySnapshot
	}
	scope := domain.StoryScope{
		Question: job.Question, AllowSpoilers: job.AllowSpoilers, Snapshot: snapshot, Chapters: chapters,
		OpeningOnly:      domain.CompanionOpening(job.Question),
		ValidateSnapshot: func(ctx context.Context, tx pgx.Tx) error { return job.validateScope(ctx, tx) },
	}
	cards, err := domain.LookupStoryAt(ctx, t.db, job.Work, job.EffectiveChapter, job.EffectiveScene, tool, query, job.Version, job.ReadingAnchor, scope)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrScopeChanged
	}
	// Character roles are drawn from the full-series cast profile. Go resolves
	// appearances and portraits separately, using the frozen visible scope.
	cards = slices.DeleteFunc(cards, func(card domain.Card) bool { return card.Kind == "character" })
	return cards, err
}

func (t *explorationTurnTools) History(ctx context.Context) ([]domain.HistoryEntry, error) {
	rows, err := t.db.Query(ctx, q.Exploration["History"], t.Job.Run)
	if err != nil {
		return nil, err
	}
	t.history, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (entry domain.HistoryEntry, err error) {
		err = row.Scan(&entry.Question, &entry.Answer, nil)
		return
	})
	return t.history, err
}

func (t *explorationTurnTools) Search(ctx context.Context, query string) ([]domain.Card, error) {
	var title, edition string
	if err := t.db.QueryRow(ctx, q.GoSearchWork, t.Job.Work, t.Job.Version).Scan(&title, &edition); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrScopeChanged
		}
		return nil, err
	}
	return t.search(ctx, title, edition, query)
}

func (t *explorationTurnTools) withFrozenScope(ctx context.Context, read func(pgx.Tx, domain.FrozenScope) error) error {
	err := pgx.BeginTxFunc(ctx, t.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := t.Job.validateScope(ctx, tx); err != nil {
			return err
		}
		return read(tx, t.Job.frozenScope())
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ErrScopeChanged
	}
	return err
}

func (job ExplorationJob) frozenScope() domain.FrozenScope {
	scope := domain.FrozenScope{
		Work: job.Work, Version: job.Version, EffectiveChapter: job.EffectiveChapter,
		EffectiveScene: job.EffectiveScene, ReadingAnchor: job.ReadingAnchor,
		AllowSpoilers: job.AllowSpoilers, Members: job.Members, Question: job.Question,
	}
	if job.StorySnapshot != nil {
		scope.StorySnapshot = *job.StorySnapshot
	}
	return scope
}

func (t *explorationTurnTools) FutureEvidenceExists(ctx context.Context, question string) (exists bool, err error) {
	err = t.withFrozenScope(ctx, func(tx pgx.Tx, scope domain.FrozenScope) error {
		exists, err = domain.FutureEvidenceExists(ctx, tx, scope, question)
		return err
	})
	return
}

func (t *explorationTurnTools) CompanionScope(ctx context.Context) (guard domain.CompanionScope, err error) {
	err = t.withFrozenScope(ctx, func(tx pgx.Tx, scope domain.FrozenScope) error {
		guard, err = domain.ReadCompanionScope(ctx, tx, scope)
		return err
	})
	return
}

func (t *explorationTurnTools) Publish(answer string, cards []domain.Card, update domain.CompanionUpdate) error {
	paragraphs := countAnswerParagraphs(answer)
	if update.ResolveMedia && len(cards) > 0 {
		ids := make([]string, 0, len(cards))
		for _, card := range cards {
			ids = append(ids, card.ID)
		}
		if !slices.Equal(ids, t.mediaCards) || paragraphs != t.mediaParagraphs {
			var resolved []ExplorationMedia
			subjects := []string{t.Job.Question}
			for i := len(t.history) - 1; i >= 0; i-- {
				subjects = append(subjects, t.history[i].Question, t.history[i].Answer)
			}
			subjects = append(subjects, answer)
			err := t.withFrozenScope(t.ctx, func(tx pgx.Tx, scope domain.FrozenScope) (err error) {
				resolved, err = domain.ResolveMedia(t.ctx, tx, scope, cards, subjects, paragraphs)
				return err
			})
			if err != nil {
				return err
			}
			// Preserve the placement and payload of media the reader has already seen.
			for _, item := range resolved {
				if slices.ContainsFunc(t.media, func(old ExplorationMedia) bool { return item.ID == old.ID }) {
					continue
				}
				for _, id := range item.CardIDs {
					for _, binding := range update.Bindings {
						if slices.Contains(binding.CardIDs, id) {
							item.AfterParagraph = max(item.AfterParagraph, binding.Paragraph)
							break
						}
					}
				}
				t.media = append(t.media, item)
			}
			t.mediaCards, t.mediaParagraphs = ids, paragraphs
		}
	}
	presentation := &CompanionPresentation{Media: t.media, FollowUps: update.FollowUps}
	for _, binding := range update.Bindings {
		presentation.Bindings = append(presentation.Bindings, AnswerBinding{Paragraph: binding.Paragraph, CardIDs: binding.CardIDs})
	}
	if err := t.TurnExecution.Publish(answer, cards, presentation); err != nil {
		return err
	}
	if update.Final {
		t.TurnExecution.artifact = companionArtifact(t.Job.frozenScope(), cards, update.ArtifactText)
	}
	return nil
}
