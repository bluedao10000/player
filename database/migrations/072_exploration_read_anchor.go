package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 072_exploration_read_anchor.sql
var explorationReadAnchorSchema string

func addExplorationReadAnchor(db *gorm.DB) error {
	return db.Exec(explorationReadAnchorSchema).Error
}
