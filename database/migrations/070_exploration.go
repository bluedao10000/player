package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 070_exploration.sql
var explorationSchema string

func addExploration(db *gorm.DB) error {
	return db.Exec(explorationSchema).Error
}
