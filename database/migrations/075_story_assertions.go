package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 075_story_assertions.sql
var storySchema string

func addStoryAssertions(db *gorm.DB) error {
	return db.Exec(storySchema).Error
}
