// Package config reads process configuration without mutating the environment.
package config

import (
	"errors"
	"os"
	"path/filepath"

	"folio.local/apps/api/content/internal/agentclient"

	"github.com/spf13/viper"
)

// ArchiveDir returns the configured or per-user archive root. If the user
// directory is unavailable, the path is relative and only valid for the legacy
// model-usage outbox. Snapshot callers must propagate the error.
func ArchiveDir() (string, error) {
	if dir := os.Getenv("KNOWLEDGE_ARCHIVE_DIR"); dir != "" {
		return dir, nil
	}
	base, err := os.UserConfigDir()
	return filepath.Join(base, "tidepost", "knowledge-archive"), err
}

// MediaDir is the volume shared with the Agent's media worker.
func MediaDir() string {
	if dir := os.Getenv("FOLIO_MEDIA_DIR"); dir != "" {
		return dir
	}
	return "/media"
}

func environment() *viper.Viper {
	v := viper.New()
	v.AutomaticEnv()
	return v
}

func LoadCompanionAgent(override string) (agentclient.Target, error) {
	keys := map[agentclient.Scope]string{
		agentclient.ProducerScope: os.Getenv("FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER"),
		agentclient.UsageScope:    os.Getenv("FOLIO_AGENT_PRODUCER_TOKEN_USAGE"),
	}
	target, err := agentclient.NewTarget(os.Getenv("FOLIO_AGENT_PRODUCER_URL"), keys)
	if err != nil {
		return agentclient.Target{}, err
	}
	if override != "" && !target.MatchesEndpoint(override) {
		return agentclient.Target{}, errors.New("step agent must match the configured producer endpoint")
	}
	return target, nil
}

func Database() (url string, verifyOnly bool) {
	v := environment()
	return v.GetString("DATABASE_URL"), v.GetString("KNOWLEDGE_VERIFY_SCHEMA_ONLY") == "true"
}
