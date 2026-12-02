package reader

import (
	"context"
	"errors"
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
	names, err := s.editionCastNames(ctx, version)
	if err != nil {
		return "", err
	}
	return correctStoryCast(names, byID, question, answer, artifact), nil
}

func (s service) editionCastNames(ctx context.Context, version int64) ([]string, error) {
	rows, err := s.db.Query(ctx, q.Exploration["AssertionCharacterNames"], version)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

func addsCastMember(names []string, text, proof string) bool {
	return slices.ContainsFunc(names, func(name string) bool {
		return strings.Contains(text, name) && !strings.Contains(proof, name)
	})
}

// Final-reviewed text is an authenticated Pi result. Persist only the exact visible
// blocks covered by its review and the union of their turn-bound citations.
func (s service) finalStoryReply(ctx context.Context, version int64, question, answer string, artifact *exploreArtifact, cards []domain.Card) (explorationReply, bool, error) {
	if artifact == nil || !artifact.valid(cards) || len(cards) == 0 {
		return explorationReply{}, false, errors.New("invalid final story artifact")
	}
	byID := make(map[string]domain.Card, len(cards))
	for _, c := range cards {
		if c.Kind != "assertion" && c.Kind != "evidence" {
			return explorationReply{}, false, errors.New("invalid final story source")
		}
		byID[c.ID] = c
	}
	parts := make([]string, 0, len(artifact.Items))
	used := make(map[string]bool, len(cards))
	for _, item := range artifact.Items {
		parts = append(parts, item.Text)
		for _, id := range item.CardIDs {
			used[id] = true
		}
	}
	if strings.Join(parts, "\n\n") != answer || len(used) != len(cards) {
		return explorationReply{}, false, errors.New("final story answer does not match reviewed items and citations")
	}
	names, err := s.editionCastNames(ctx, version)
	if err != nil {
		return explorationReply{}, true, err
	}
	for _, item := range artifact.Items {
		excerpts := make([]string, 0, len(item.CardIDs))
		for _, id := range item.CardIDs {
			excerpts = append(excerpts, byID[id].Text)
		}
		if addsCastMember(names, item.Text, strings.Join(excerpts, "\n")) {
			// Replacing a paragraph here would bypass the independent whole-answer
			// review (and could change the antecedent of the following paragraph).
			gap := "这个细节还没法确认。"
			for _, code := range []string{"story_scope", "character_knowledge", "reader_theory"} {
				if scoped := domain.StoryGap(question, code); scoped != "" {
					gap = scoped
					break
				}
			}
			return explorationReply{Answer: gap, Cards: []domain.Card{}}, false, nil
		}
	}
	return explorationReply{Answer: answer, Cards: cards, Artifact: artifact}, false, nil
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
		if !addsCastMember(names, item.Text, proof) {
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
