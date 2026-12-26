// Package migrations applies ordered PostgreSQL changes using the existing deployment ledger.
package migrations

import (
	_ "embed"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
)

//go:embed foreign_project.sql
var foreignProjectSchema string

//go:embed init.sql
var baseline string

//go:embed 066_workbench.sql
var workbenchSchema string

//go:embed 067_workbench_data.sql
var workbenchDataSchema string

//go:embed 068_portrait_budget.sql
var portraitBudgetSchema string

//go:embed 069_growth.sql
var growthSchema string

//go:embed 070_exploration.sql
var explorationSchema string

//go:embed 071_exploration_sessions.sql
var explorationSessionsSchema string

//go:embed 072_exploration_read_anchor.sql
var explorationReadAnchorSchema string

//go:embed 073_exploration_answer_cards.sql
var explorationAnswerCardSchema string

//go:embed 075_story_assertions.sql
var storySchema string

//go:embed 076_exploration_answer_status.sql
var explorationAnswerStatusSchema string

//go:embed 077_story_branches.sql
var storyBranchSchema string

//go:embed 078_story_memory_and_receipts.sql
var storyReceiptSchema string

//go:embed 079_story_understanding_checkpoint.sql
var storyUnderstandingSchema string

//go:embed 080_reader_ai_turn_quota.sql
var readerAIQuotaSchema string

//go:embed 081_exploration_runtime.sql
var explorationRuntimeSchema string

//go:embed 082_exploration_events.sql
var explorationEventsSchema string

//go:embed 083_reader_credit_usage.sql
var readerCreditUsageSchema string

//go:embed 084_store_subscriptions.sql
var storeSubscriptionsSchema string

//go:embed 085_companion_packs.sql
var companionPacksSchema string

//go:embed 086_companion_media_catalog.sql
var companionMediaSchema string

//go:embed 087_companion_media_backfill.sql
var companionMediaBackfillSchema string

func executeSQL(statement string) func(*gorm.DB) error {
	return func(tx *gorm.DB) error { return tx.Exec(statement).Error }
}

func section(name string) string { return migrationSection(baseline, name) }

func migrationSection(source, name string) string {
	_, body, found := strings.Cut(source, "\n-- name: "+name+"\n")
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

func baselineStep(version string) migration {
	return migration{version, func(tx *gorm.DB) error { return tx.Exec(section(version)).Error }}
}

//go:embed 092_site_knowledge.sql
var siteKnowledgeSchema string

//go:embed 093_reader_position_languages.sql
var readerPositionLanguagesSchema string

//go:embed 094_exploration_response_locale.sql
var explorationResponseLocaleSchema string

//go:embed 095_global_reader_compat.sql
var globalReaderSchema string

//go:embed 096_paypal_compat.sql
var payPalSchema string

//go:embed 097_reader_account_deletion.sql
var readerAccountDeletionSchema string

//go:embed 098_reader_roleplay.sql
var readerRoleplaySchema string

//go:embed 099_guest_trial.sql
var guestTrialSchema string

//go:embed 100_reader_episode_progress.sql
var readerEpisodeProgressSchema string

//go:embed 101_pack_metrics.sql
var packMetricsSchema string

//go:embed 102_reader_chat_allowances.sql
var readerChatAllowances string

//go:embed 103_roleplay_runs.sql
var roleplayRuns string

//go:embed 104_chat_suggestions.sql
var chatSuggestionsSchema string

//go:embed 105_pack_conversions.sql
var packConversions string

//go:embed upgrade_checks.sql
var upgradeChecks string

// Previous releases may have installed this schema under a different version ID.
func installMissingSchema(schema, installedQuery string) func(*gorm.DB) error {
	return func(tx *gorm.DB) error {
		var installed bool
		if err := tx.Raw(installedQuery).Scan(&installed).Error; err != nil {
			return err
		}
		if installed {
			return nil
		}
		return tx.Exec(schema).Error
	}
}

func versions() []migration {
	var steps []migration
	for i := 1; i <= 48; i++ {
		version := fmt.Sprintf("%03d.sql", i)
		steps = append(steps, baselineStep(version))
	}
	steps = append(steps, migration{"049.sql", addBackupAttempts})
	for i := 50; i <= 65; i++ {
		version := fmt.Sprintf("%03d.sql", i)
		steps = append(steps, baselineStep(version))
	}
	return append(steps,
		migration{"066.sql", executeSQL(workbenchSchema)},
		migration{"067.sql", executeSQL(workbenchDataSchema)},
		migration{"068.sql", executeSQL(portraitBudgetSchema)},
		migration{"069.sql", executeSQL(growthSchema)},
		migration{"070.sql", executeSQL(explorationSchema)},
		migration{"071.sql", executeSQL(explorationSessionsSchema)},
		migration{"072.sql", executeSQL(explorationReadAnchorSchema)},
		migration{"073.sql", executeSQL(explorationAnswerCardSchema)},
		baselineStep("074.sql"),
		migration{"075.sql", executeSQL(storySchema)},
		migration{"076.sql", executeSQL(explorationAnswerStatusSchema)},
		migration{"077.sql", executeSQL(storyBranchSchema)},
		migration{"078.sql", executeSQL(storyReceiptSchema)},
		migration{"079.sql", executeSQL(storyUnderstandingSchema)},
		migration{"080.sql", executeSQL(readerAIQuotaSchema)},
		migration{"081.sql", executeSQL(explorationRuntimeSchema)},
		migration{"082.sql", executeSQL(explorationEventsSchema)},
		migration{"083.sql", executeSQL(readerCreditUsageSchema)},
		migration{"084.sql", executeSQL(storeSubscriptionsSchema)},
		migration{"085.sql", executeSQL(companionPacksSchema)},
		migration{"086.sql", executeSQL(companionMediaSchema)},
		migration{"087.sql", executeSQL(companionMediaBackfillSchema)},
		migration{"092.sql", installMissingSchema(siteKnowledgeSchema, migrationSection(upgradeChecks, "siteKnowledge"))},
		migration{"093.sql", installMissingSchema(readerPositionLanguagesSchema, migrationSection(upgradeChecks, "readerPositionLanguages"))},
		migration{"094.sql", installMissingSchema(explorationResponseLocaleSchema, migrationSection(upgradeChecks, "explorationResponseLocale"))},
		migration{"095.sql", installMissingSchema(globalReaderSchema, migrationSection(upgradeChecks, "globalReader"))},
		migration{"096.sql", installMissingSchema(payPalSchema, migrationSection(upgradeChecks, "payPal"))},
		migration{"097.sql", executeSQL(readerAccountDeletionSchema)},
		migration{"098.sql", executeSQL(readerRoleplaySchema)},
		migration{"099.sql", executeSQL(guestTrialSchema)},
		migration{"100.sql", executeSQL(readerEpisodeProgressSchema)},
		migration{"101.sql", executeSQL(packMetricsSchema)},
		migration{"102.sql", executeSQL(readerChatAllowances)},
		migration{"103.sql", executeSQL(roleplayRuns)},
		migration{"104.sql", executeSQL(chatSuggestionsSchema)},
		migration{"105.sql", executeSQL(packConversions)},
	)
}

// Version numbers overlap across projects after their shared migration baseline.
func verifyProject(db *gorm.DB) error {
	var foreign bool
	if err := db.Raw(foreignProjectSchema).Scan(&foreign).Error; err != nil {
		return err
	}
	if foreign {
		return fmt.Errorf("database belongs to a different Story project, expected folio-player")
	}
	return nil
}

// Apply and the previous pgx migrator share a lock and immutable version IDs.
func Apply(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(section("lock")).Error; err != nil {
			return err
		}
		if err := verifyProject(tx); err != nil {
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
	if err := verifyProject(db); err != nil {
		return err
	}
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
