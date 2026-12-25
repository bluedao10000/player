package reader

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log"
	"net"
	"os"
	"strings"
	"time"
	"unicode"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/internal/service/aiprovider"
	domain "folio.local/apps/api/internal/service/exploration"
)

const (
	harnessReleaseFileEnv  = "FOLIO_HARNESS_RELEASE_FILE"
	maxHarnessReleaseBytes = 64 << 10
	harnessFamilyRoleplay  = "role-dialogue"
	harnessFamilyStoryQA   = "story-qa"
	harnessOutcomeOK       = "ok"
	harnessOutcomeError    = "error"
	harnessOutcomeTimeout  = "timeout"
)

type harnessReleaseFile struct {
	ExpiresAt string                `json:"expiresAt"`
	Releases  []harnessReleaseEntry `json:"releases"`
}

type harnessReleaseEntry struct {
	TaskFamily    string `json:"taskFamily"`
	RunID         string `json:"runId"`
	CanaryPercent int    `json:"canaryPercent"`
	Model         string `json:"model"`
	Suffix        string `json:"suffix"`
}

type harnessCanaryMatch struct {
	TaskFamily string
	RunID      string
	Suffix     string
}

var (
	harnessNow      = time.Now
	harnessTurnLogf = log.Printf
)

func resolveHarnessCanary(taskFamily, currentModel, sessionID string) (harnessCanaryMatch, bool) {
	path := strings.TrimSpace(os.Getenv(harnessReleaseFileEnv))
	if path == "" {
		return harnessCanaryMatch{}, false
	}
	return resolveHarnessCanaryFromFile(path, taskFamily, currentModel, sessionID, harnessNow())
}

func resolveHarnessCanaryFromFile(path, taskFamily, currentModel, sessionID string, now time.Time) (harnessCanaryMatch, bool) {
	if taskFamily != harnessFamilyRoleplay && taskFamily != harnessFamilyStoryQA {
		return harnessCanaryMatch{}, false
	}
	currentModel = strings.TrimSpace(currentModel)
	sessionID = strings.TrimSpace(sessionID)
	if path == "" || currentModel == "" || sessionID == "" {
		return harnessCanaryMatch{}, false
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() || info.Size() <= 0 || info.Size() > maxHarnessReleaseBytes {
		return harnessCanaryMatch{}, false
	}
	raw, err := os.ReadFile(path)
	if err != nil || len(raw) == 0 || len(raw) > maxHarnessReleaseBytes {
		return harnessCanaryMatch{}, false
	}

	var doc harnessReleaseFile
	if err := json.Unmarshal(raw, &doc); err != nil {
		return harnessCanaryMatch{}, false
	}
	expiresAt, err := parseHarnessExpiry(doc.ExpiresAt)
	if err != nil || !now.Before(expiresAt) {
		return harnessCanaryMatch{}, false
	}

	seenFamilies := make(map[string]bool, len(doc.Releases))
	var matched *harnessReleaseEntry
	for i := range doc.Releases {
		entry := &doc.Releases[i]
		if !validHarnessReleaseEntry(*entry) {
			return harnessCanaryMatch{}, false
		}
		if seenFamilies[entry.TaskFamily] {
			return harnessCanaryMatch{}, false
		}
		seenFamilies[entry.TaskFamily] = true
		if entry.TaskFamily == taskFamily {
			matched = entry
		}
	}
	if matched == nil || matched.CanaryPercent <= 0 {
		return harnessCanaryMatch{}, false
	}
	if strings.TrimSpace(matched.Model) != currentModel {
		return harnessCanaryMatch{}, false
	}
	if !harnessSessionInCanary(taskFamily, matched.RunID, sessionID, matched.CanaryPercent) {
		return harnessCanaryMatch{}, false
	}
	return harnessCanaryMatch{
		TaskFamily: matched.TaskFamily,
		RunID:      matched.RunID,
		Suffix:     matched.Suffix,
	}, true
}

func parseHarnessExpiry(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, errors.New("missing expiresAt")
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC3339Nano, raw)
}

func validHarnessReleaseEntry(entry harnessReleaseEntry) bool {
	if entry.TaskFamily != harnessFamilyRoleplay && entry.TaskFamily != harnessFamilyStoryQA {
		return false
	}
	if !validHarnessToken(entry.RunID) {
		return false
	}
	if entry.CanaryPercent < 0 || entry.CanaryPercent > 100 {
		return false
	}
	if strings.TrimSpace(entry.Model) == "" || strings.TrimSpace(entry.Suffix) == "" {
		return false
	}
	return true
}

func validHarnessToken(v string) bool {
	if len(v) == 0 || len(v) > 128 {
		return false
	}
	for _, r := range v {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == '=' {
			return false
		}
	}
	return true
}

func harnessSessionInCanary(taskFamily, runID, sessionID string, percent int) bool {
	if percent <= 0 {
		return false
	}
	if percent >= 100 {
		return true
	}
	sum := sha256.Sum256([]byte(taskFamily + "\x00" + runID + "\x00" + sessionID))
	bucket := int(binary.BigEndian.Uint64(sum[:8]) % 100)
	return bucket < percent
}

func wrapRoleplayCanaryModel(base roleplay.Model, suffix string) roleplay.Model {
	if base == nil || suffix == "" {
		return base
	}
	return roleplay.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		return base.Roleplay(ctx, instructions+suffix, prompt)
	})
}

type harnessSuffixStreamModel struct {
	base   domain.StreamModel
	suffix string
}

func (m harnessSuffixStreamModel) Stream(ctx context.Context, prompt, input string, yield func(string) error) error {
	return m.base.Stream(ctx, prompt+m.suffix, input, yield)
}

func classifyHarnessOutcome(ctx context.Context, err error, errorCode string) string {
	if err == nil {
		return harnessOutcomeOK
	}
	if errorCode == "upstream_timeout" {
		return harnessOutcomeTimeout
	}
	if errors.Is(err, context.DeadlineExceeded) || (ctx != nil && errors.Is(ctx.Err(), context.DeadlineExceeded)) {
		return harnessOutcomeTimeout
	}
	var streamErr *aiprovider.StreamError
	if errors.As(err, &streamErr) && streamErr.Code == "upstream_timeout" {
		return harnessOutcomeTimeout
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return harnessOutcomeTimeout
	}
	return harnessOutcomeError
}

func emitHarnessTurnLog(match harnessCanaryMatch, outcome string) {
	harnessTurnLogf("harness_turn family=%s run=%s outcome=%s", match.TaskFamily, match.RunID, outcome)
}
