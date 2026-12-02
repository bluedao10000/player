// Package migrations applies ordered PostgreSQL changes using the existing deployment ledger.
package migrations

import (
	_ "embed"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
)

//go:embed init.sql
var baseline string

func section(name string) string {
	_, body, found := strings.Cut(baseline, "\n-- name: "+name+"\n")
	if !found {
		panic("missing migration section: " + name)
	}
	sql, _, _ := strings.Cut(body, "\n-- name: ")
	return sql
}

type appliedVersion struct {
	Version   string    `gorm:"type:text;primaryKey"`
	AppliedAt time.Time `gorm:"type:timestamptz;not null;default:now()"`
}

func (appliedVersion) TableName() string { return "knowledge_migrations" }

type migration struct {
	version string
	up      func(*gorm.DB) error
}

func versions() []migration {
	var steps []migration
	for i := 1; i <= 48; i++ {
		version := fmt.Sprintf("%03d.sql", i)
		steps = append(steps, migration{version, func(tx *gorm.DB) error {
			return tx.Exec(section(version)).Error
		}})
	}
	steps = append(steps, migration{"049.sql", addBackupAttempts})
	for i := 50; i <= 65; i++ {
		version := fmt.Sprintf("%03d.sql", i)
		steps = append(steps, migration{version, func(tx *gorm.DB) error {
			return tx.Exec(section(version)).Error
		}})
	}
	return append(steps, migration{"066.sql", addWorkbench}, migration{"067.sql", addWorkbenchData}, migration{"068.sql", addPortraitBudget}, migration{"069.sql", addGrowth}, migration{"070.sql", addExploration}, migration{"071.sql", addExplorationSessions}, migration{"072.sql", addExplorationReadAnchor}, migration{"073.sql", addExplorationAnswerCards}, migration{"074.sql", func(tx *gorm.DB) error {
		return tx.Exec(section("074.sql")).Error
	}}, migration{"075.sql", addStoryAssertions})
}

// Apply and the previous pgx migrator share a lock and immutable version IDs.
func Apply(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(section("lock")).Error; err != nil {
			return err
		}
		if !tx.Migrator().HasTable(&appliedVersion{}) {
			if err := tx.Migrator().CreateTable(&appliedVersion{}); err != nil {
				return err
			}
		}
		var records []appliedVersion
		if err := tx.Find(&records).Error; err != nil {
			return err
		}
		installed := make(map[string]bool, len(records))
		for _, record := range records {
			installed[record.Version] = true
		}
		for _, step := range versions() {
			if installed[step.version] {
				continue
			}
			if err := step.up(tx); err != nil {
				return fmt.Errorf("migration %s: %w", step.version, err)
			}
			if err := tx.Create(&appliedVersion{Version: step.version}).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// Verify uses SELECT only so readers and restricted workers do not need DDL rights.
func Verify(db *gorm.DB) error {
	var expected []string
	for _, step := range versions() {
		expected = append(expected, step.version)
	}
	var installed int64
	if err := db.Model(&appliedVersion{}).Where(map[string]any{"version": expected}).Count(&installed).Error; err != nil {
		return err
	}
	if installed != int64(len(expected)) {
		return fmt.Errorf("schema requires %d migrations, found %d", len(expected), installed)
	}
	return nil
}
