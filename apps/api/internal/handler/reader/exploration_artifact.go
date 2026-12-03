package reader

import (
	"strings"
	"unicode/utf8"

	domain "anime-agent/api/internal/service/exploration"
)

type explorationReply struct {
	AnswerStatus string
	Answer       string
	Cards        []domain.Card
	Artifact     *exploreArtifact
}

type exploreArtifact struct {
	Kind  string                `json:"kind"`
	Title string                `json:"title"`
	Items []exploreArtifactItem `json:"items"`
}

type exploreArtifactItem struct {
	Label   string   `json:"label"`
	Text    string   `json:"text"`
	CardIDs []string `json:"cardIds"`
}

func boundedText(text string, limit int) bool {
	return strings.TrimSpace(text) != "" && utf8.RuneCountInString(text) <= limit
}

func (a *exploreArtifact) valid(cards []domain.Card) bool {
	if a == nil {
		return true
	}
	switch a.Kind {
	case "answer", "character", "world", "timeline":
	default:
		return false
	}
	if !boundedText(a.Title, 160) || len(a.Items) == 0 || len(a.Items) > 12 {
		return false
	}
	cited := make(map[string]bool, len(cards))
	for _, card := range cards {
		cited[card.ID] = true
	}
	for _, item := range a.Items {
		if !boundedText(item.Label, 160) || !boundedText(item.Text, 1200) || len(item.CardIDs) == 0 || len(item.CardIDs) > len(cards) {
			return false
		}
		for _, id := range item.CardIDs {
			if !cited[id] {
				return false
			}
		}
	}
	return true
}

// Older or incomplete Pi replies may have verified web evidence but no layout.
// Keep the cited excerpts as a usable source card alongside the answer.
func sourceAnswerCard(question string, cards []domain.Card) *exploreArtifact {
	var items []exploreArtifactItem
	for _, card := range cards {
		if card.Kind != "web" {
			continue
		}
		items = append(items, exploreArtifactItem{Label: excerpt(card.Title, 160), Text: excerpt(card.Text, 1200), CardIDs: []string{card.ID}})
		if len(items) == 12 {
			break
		}
	}
	if len(items) == 0 {
		return nil
	}
	return &exploreArtifact{Kind: "answer", Title: excerpt(question, 160), Items: items}
}

func excerpt(text string, limit int) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) <= limit {
		return string(runes)
	}
	return string(runes[:limit-1]) + "…"
}
