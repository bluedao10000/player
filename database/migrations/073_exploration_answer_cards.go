package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 073_exploration_answer_cards.sql
var explorationAnswerCardSchema string

func addExplorationAnswerCards(db *gorm.DB) error {
	return db.Exec(explorationAnswerCardSchema).Error
}
