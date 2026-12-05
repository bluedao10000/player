package reader

import (
	"context"
	"errors"
	"fmt"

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
	search func(context.Context, string, string, string) ([]domain.Card, error)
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
		ValidateSnapshot: func(ctx context.Context, tx pgx.Tx) error { return job.validateScope(ctx, tx) },
	}
	cards, err := domain.LookupStoryAt(ctx, t.db, job.Work, job.EffectiveChapter, job.EffectiveScene, tool, query, job.Version, job.ReadingAnchor, scope)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrScopeChanged
	}
	return cards, err
}

func (t *explorationTurnTools) History(ctx context.Context) ([]domain.HistoryEntry, error) {
	rows, err := t.db.Query(ctx, q.Exploration["History"], t.Job.Run)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (entry domain.HistoryEntry, err error) {
		err = row.Scan(&entry.Question, &entry.Answer, nil)
		return
	})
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

func (t *explorationTurnTools) Publish(answer string, cards []domain.Card, bindings []domain.EvidenceBinding) error {
	presentation := &CompanionPresentation{}
	for _, binding := range bindings {
		presentation.Bindings = append(presentation.Bindings, AnswerBinding{Paragraph: binding.Paragraph, CardIDs: binding.CardIDs})
	}
	return t.TurnExecution.Publish(answer, cards, presentation)
}
