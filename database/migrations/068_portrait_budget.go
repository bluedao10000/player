package migrations

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed 068_portrait_budget.sql
var portraitBudgetSchema string

func addPortraitBudget(db *gorm.DB) error {
	return db.Exec(portraitBudgetSchema).Error
}
