package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 069_growth.sql
var growthSchema string

func addGrowth(db *gorm.DB) error {
	return db.Exec(growthSchema).Error
}
