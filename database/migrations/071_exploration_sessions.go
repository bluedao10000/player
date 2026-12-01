package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 071_exploration_sessions.sql
var explorationSessionsSchema string

func addExplorationSessions(db *gorm.DB) error {
	return db.Exec(explorationSessionsSchema).Error
}
