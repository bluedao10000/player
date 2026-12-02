package reader

import (
	"context"
	"slices"
	"strings"

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"github.com/jackc/pgx/v5"
)

// A fluent rendition may resolve an ambiguous pronoun to the wrong cast member.
// The database owns the edition cast; unpublished names never enter the prompt.
// If a segment adds a cast member absent from its citations, retain the cited
// assertion with its reviewed fact/interpretation label.
func (s service) checkStoryCast(ctx context.Context, version int64, question, answer string, artifact *exploreArtifact, cards []domain.Card) (string, error) {
	if artifact == nil || len(cards) == 0 {
		return answer, nil
	}
	if !slices.ContainsFunc(cards, func(c domain.Card) bool { return c.Kind == "assertion" }) {
		return answer, nil
	}
	byID := make(map[string]domain.Card, len(cards))
	for _, c := range cards {
		byID[c.ID] = c
	}
	rows, err := s.db.Query(ctx, q.Exploration["AssertionCharacterNames"], version)
	if err != nil {
		return "", err
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	return correctStoryCast(names, byID, question, answer, artifact), nil
}

func correctStoryCast(names []string, cards map[string]domain.Card, question, answer string, artifact *exploreArtifact) string {
	english := strings.IndexFunc(question, func(r rune) bool { return r >= 0x3400 && r <= 0x9fff }) < 0
	for i, item := range artifact.Items {
		var original domain.Card
		var excerpts []string
		for _, id := range item.CardIDs {
			c := cards[id]
			switch c.Kind {
			case "assertion":
				if original.ID == "" {
					original = c
				}
				excerpts = append(excerpts, c.Text)
			case "evidence":
				excerpts = append(excerpts, c.Text)
			}
		}
		if original.ID == "" {
			continue
		}
		proof := strings.Join(excerpts, "\n")
		added := slices.ContainsFunc(names, func(name string) bool { return strings.Contains(item.Text, name) && !strings.Contains(proof, name) })
		if !added {
			continue
		}
		// Each approved assertion is already bounded by the artifact contract.
		// A single verified claim avoids splicing actors from separate statements.
		replacement := original.Text
		artifact.Items[i].CardIDs = []string{original.ID}
		interpretation := original.AssertionType == "interpretation"
		label := "剧情事实"
		if english {
			label = "Story detail"
		}
		if interpretation {
			label = "作品解读"
			if english {
				label = "Interpretation"
			}
		}
		// Replace only this segment in the rendered prose. Missing segments (e.g.
		// a future renderer layout) are rebuilt from the checked artifact below.
		if strings.Contains(answer, item.Text) {
			answer = strings.ReplaceAll(answer, item.Text, replacement)
		} else {
			answer = ""
		}
		artifact.Items[i].Text = replacement
		artifact.Items[i].Label = label
	}
	if answer == "" {
		parts := make([]string, len(artifact.Items))
		for i, item := range artifact.Items {
			parts[i] = item.Label + " · " + item.Text
		}
		return strings.Join(parts, "\n\n")
	}
	return answer
}
