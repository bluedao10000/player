package harness

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// ErrGraderVerdictLeak indicates an attempt to inject grader or verifier
// verdict markers into a candidate configuration or candidate prompt.
var ErrGraderVerdictLeak = errors.New("grader verdict marker is forbidden in candidate prompt")

// ErrHoldoutLeak indicates an attempt to reference a held-out fixture ID or
// hash inside a candidate configuration.
var ErrHoldoutLeak = errors.New("holdout reference is forbidden in candidate configuration")

// GraderVerdictMarkers mirrors Harness²'s context tripwire so evaluator
// verdicts and rubrics cannot leak into candidate prompts.
var GraderVerdictMarkers = []string{
	"deterministic_eval_summary",
	"deterministic_eval_result",
	"judge_scope_and_deterministic_status",
	"judge findings on the rendered result",
	"grader_verdict",
	"grader verdict",
	"verifier_verdict",
	"verifier verdict",
	"passed_count",
	"pass_rate",
	"test_pass_rate",
	"the grader expects",
	"holdout_score",
	"holdout score",
	"holdout_verdict",
	"holdout verdict",
}

// ContainsGraderVerdict reports whether text includes any forbidden grader
// verdict marker (case-insensitive).
func ContainsGraderVerdict(text string) (string, bool) {
	lower := strings.ToLower(text)
	for _, marker := range GraderVerdictMarkers {
		if strings.Contains(lower, marker) {
			return marker, true
		}
	}
	return "", false
}

// AssertNoGraderVerdicts fails closed if text carries any grader verdict marker.
func AssertNoGraderVerdicts(text string) error {
	if marker, found := ContainsGraderVerdict(text); found {
		return fmt.Errorf("%w: %q", ErrGraderVerdictLeak, marker)
	}
	return nil
}

// ApplyCandidatePrompt merges safe CandidateConfig prompt parameters onto base
// model instructions without ever injecting grader verdicts or restricted keys.
// When cfg has no parameters, baseInstructions is returned unchanged.
func ApplyCandidatePrompt(baseInstructions string, cfg CandidateConfig) (string, error) {
	if err := ValidateCandidateConfig(cfg); err != nil {
		return "", err
	}
	if err := AssertNoGraderVerdicts(baseInstructions); err != nil {
		return "", err
	}
	if len(cfg.Parameters) == 0 {
		return baseInstructions, nil
	}
	keys := make([]string, 0, len(cfg.Parameters))
	for k := range cfg.Parameters {
		keys = append(keys, k)
	}
	slices.Sort(keys)

	var b strings.Builder
	b.WriteString(baseInstructions)
	if baseInstructions != "" && !strings.HasSuffix(baseInstructions, "\n") {
		b.WriteString("\n")
	}
	b.WriteString("\n[Offline Candidate Strategy: ")
	b.WriteString(strings.TrimSpace(cfg.Strategy))
	b.WriteString(" | PromptVersion: ")
	b.WriteString(strings.TrimSpace(cfg.PromptVersion))
	b.WriteString("]\n")
	for _, k := range keys {
		b.WriteString("- ")
		b.WriteString(strings.TrimSpace(k))
		b.WriteString(": ")
		b.WriteString(strings.TrimSpace(cfg.Parameters[k]))
		b.WriteString("\n")
	}
	prompt := b.String()
	if err := AssertNoGraderVerdicts(prompt); err != nil {
		return "", err
	}
	return prompt, nil
}

// StableCandidateID produces a deterministic, content-addressed candidate ID
// for (manifestID, CandidateConfig), independent of map iteration order.
func StableCandidateID(manifestID string, cfg CandidateConfig) string {
	normalized := normalizeCandidateForID(cfg)
	raw, _ := json.Marshal(struct {
		ManifestID string          `json:"manifestId"`
		Candidate  CandidateConfig `json:"candidate"`
	}{
		ManifestID: strings.TrimSpace(manifestID),
		Candidate:  normalized,
	})
	sum := sha256.Sum256(raw)
	return "cand-" + hex.EncodeToString(sum[:8])
}

// StableProposalID produces a deterministic proposal ID for one proposal slot.
func StableProposalID(composeRunID string, round, index int, dimension, parentCandidateID string) string {
	raw, _ := json.Marshal(struct {
		ComposeRunID      string `json:"composeRunId"`
		Round             int    `json:"round"`
		Index             int    `json:"index"`
		Dimension         string `json:"dimension"`
		ParentCandidateID string `json:"parentCandidateId"`
	}{
		ComposeRunID:      strings.TrimSpace(composeRunID),
		Round:             round,
		Index:             index,
		Dimension:         strings.ToLower(strings.TrimSpace(dimension)),
		ParentCandidateID: strings.TrimSpace(parentCandidateID),
	})
	sum := sha256.Sum256(raw)
	return "prop-" + hex.EncodeToString(sum[:8])
}

// StableComposeID produces a deterministic compose step ID from the run ID,
// round/index, and sorted source proposal IDs.
func StableComposeID(composeRunID string, round, index int, sourceProposalIDs []string) string {
	sorted := make([]string, len(sourceProposalIDs))
	copy(sorted, sourceProposalIDs)
	slices.Sort(sorted)
	raw, _ := json.Marshal(struct {
		ComposeRunID      string   `json:"composeRunId"`
		Round             int      `json:"round"`
		Index             int      `json:"index"`
		SourceProposalIDs []string `json:"sourceProposalIds"`
	}{
		ComposeRunID:      strings.TrimSpace(composeRunID),
		Round:             round,
		Index:             index,
		SourceProposalIDs: sorted,
	})
	sum := sha256.Sum256(raw)
	return "comp-" + hex.EncodeToString(sum[:8])
}

// TrainingFixturesHash computes an order-independent, deterministic SHA-256
// over training fixture identities and content hashes only. Holdout fixtures
// never enter this hash, and the caller's slice is never mutated.
func TrainingFixturesHash(fixtures []Fixture) string {
	type entry struct {
		ID         string `json:"id"`
		TaskFamily string `json:"taskFamily"`
		HashSHA256 string `json:"hashSha256"`
	}
	entries := make([]entry, len(fixtures))
	for i, f := range fixtures {
		entries[i] = entry{
			ID:         strings.TrimSpace(f.ID),
			TaskFamily: strings.TrimSpace(f.TaskFamily),
			HashSHA256: strings.ToLower(strings.TrimSpace(f.HashSHA256)),
		}
	}
	slices.SortFunc(entries, func(a, b entry) int {
		if cmp := strings.Compare(a.ID, b.ID); cmp != 0 {
			return cmp
		}
		if cmp := strings.Compare(a.TaskFamily, b.TaskFamily); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.HashSHA256, b.HashSHA256)
	})
	raw, _ := json.Marshal(entries)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// StableComposeRunID produces a deterministic compose run ID from the manifest,
// training fixture identities/hashes, and resolved generator configuration.
func StableComposeRunID(manifest Manifest, set FixtureSet, resolved ResolvedGeneratorConfig) string {
	raw, _ := json.Marshal(struct {
		ManifestHash     string                  `json:"manifestHash"`
		FixtureSetID     string                  `json:"fixtureSetId"`
		TrainingHash     string                  `json:"trainingHash"`
		ResolvedSettings ResolvedGeneratorConfig `json:"resolvedSettings"`
	}{
		ManifestHash:     manifest.Hash(),
		FixtureSetID:     set.ID,
		TrainingHash:     TrainingFixturesHash(set.Fixtures),
		ResolvedSettings: resolved,
	})
	sum := sha256.Sum256(raw)
	return "crun-" + hex.EncodeToString(sum[:8])
}

func normalizeCandidateForID(cfg CandidateConfig) CandidateConfig {
	out := CandidateConfig{
		PromptVersion: strings.TrimSpace(cfg.PromptVersion),
		Strategy:      strings.TrimSpace(cfg.Strategy),
		Model:         strings.TrimSpace(cfg.Model),
	}
	if len(cfg.Parameters) > 0 {
		out.Parameters = make(map[string]string, len(cfg.Parameters))
		for k, v := range cfg.Parameters {
			out.Parameters[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return out
}

func cloneFixtures(fixtures []Fixture) []Fixture {
	out := make([]Fixture, len(fixtures))
	for i, f := range fixtures {
		f.Payload = slices.Clone(f.Payload)
		out[i] = f
	}
	return out
}

// HoldoutFilter tracks both held-out fixture IDs and content hashes so
// training evidence sanitization and candidate validation block ID-based and
// hash-based holdout leakage even when TaskID is spoofed or empty.
type HoldoutFilter struct {
	IDs    map[string]bool
	Hashes map[string]bool
}

// NewHoldoutFilter builds the complete ID and hash index for a manifest and
// fixture set's held-out fixtures.
func NewHoldoutFilter(manifest Manifest, set FixtureSet) HoldoutFilter {
	f := HoldoutFilter{
		IDs:    make(map[string]bool, len(manifest.Holdout.IDs)+len(set.Holdout)),
		Hashes: make(map[string]bool, len(set.Holdout)*2),
	}
	for _, id := range manifest.Holdout.IDs {
		if norm := strings.ToLower(strings.TrimSpace(id)); norm != "" {
			f.IDs[norm] = true
		}
	}
	for _, h := range set.Holdout {
		if norm := strings.ToLower(strings.TrimSpace(h.ID)); norm != "" {
			f.IDs[norm] = true
		}
		if norm := strings.ToLower(strings.TrimSpace(h.HashSHA256)); norm != "" {
			f.Hashes[norm] = true
		}
		if len(h.Payload) > 0 {
			if norm := strings.ToLower(strings.TrimSpace(HashJSON(h.Payload))); norm != "" {
				f.Hashes[norm] = true
			}
		}
	}
	return f
}

func (f HoldoutFilter) MatchesID(id string) bool {
	if len(f.IDs) == 0 {
		return false
	}
	return f.IDs[strings.ToLower(strings.TrimSpace(id))]
}

func (f HoldoutFilter) MatchesHash(hash string) bool {
	if len(f.Hashes) == 0 {
		return false
	}
	return f.Hashes[strings.ToLower(strings.TrimSpace(hash))]
}

// MatchesTrace reports whether a trace belongs to a held-out fixture by TaskID,
// FixtureHash, RequestFingerprint, or event request fingerprint.
func (f HoldoutFilter) MatchesTrace(tr Trace) bool {
	if f.MatchesID(tr.TaskID) || f.MatchesHash(tr.FixtureHash) || f.MatchesHash(tr.RequestFingerprint) {
		return true
	}
	for _, ev := range tr.Events {
		if ev.Request != nil && f.MatchesHash(ev.Request.Fingerprint) {
			return true
		}
	}
	return false
}

// MatchesCase reports whether an evaluation CaseResult belongs to holdout by
// flag, FixtureID, or trace identity/hash.
func (f HoldoutFilter) MatchesCase(cr CaseResult) bool {
	return cr.Holdout || f.MatchesID(cr.FixtureID) || f.MatchesTrace(cr.Trace)
}

// AssertNoHoldoutLeak rejects any CandidateConfig that references a held-out
// fixture ID or hash in PromptVersion, Strategy, Model, or any Parameter key
// or value.
func (f HoldoutFilter) AssertNoHoldoutLeak(cfg CandidateConfig) error {
	checkField := func(field, value string) error {
		if strings.TrimSpace(value) == "" {
			return nil
		}
		lower := strings.ToLower(value)
		for hash := range f.Hashes {
			if strings.Contains(lower, hash) {
				return fmt.Errorf("%w: %s references holdout fixture hash", ErrHoldoutLeak, field)
			}
		}
		for id := range f.IDs {
			if containsTokenFold(value, id) {
				return fmt.Errorf("%w: %s references holdout fixture id %q", ErrHoldoutLeak, field, id)
			}
		}
		return nil
	}
	if err := checkField("candidate.promptVersion", cfg.PromptVersion); err != nil {
		return err
	}
	if err := checkField("candidate.strategy", cfg.Strategy); err != nil {
		return err
	}
	if err := checkField("candidate.model", cfg.Model); err != nil {
		return err
	}
	keys := make([]string, 0, len(cfg.Parameters))
	for k := range cfg.Parameters {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		if err := checkField(fmt.Sprintf("candidate.parameters[%q] key", k), k); err != nil {
			return err
		}
		if err := checkField(fmt.Sprintf("candidate.parameters[%q]", k), cfg.Parameters[k]); err != nil {
			return err
		}
	}
	return nil
}

func containsTokenFold(text, token string) bool {
	lowerText := strings.ToLower(text)
	lowerToken := strings.ToLower(strings.TrimSpace(token))
	if lowerToken == "" || len(lowerText) < len(lowerToken) {
		return false
	}
	for offset := 0; offset <= len(lowerText)-len(lowerToken); {
		idx := strings.Index(lowerText[offset:], lowerToken)
		if idx < 0 {
			return false
		}
		start := offset + idx
		end := start + len(lowerToken)
		leftOK := start == 0 || !isASCIIAlphaNum(lowerText[start-1])
		rightOK := end == len(lowerText) || !isASCIIAlphaNum(lowerText[end])
		if leftOK && rightOK {
			return true
		}
		offset = start + 1
	}
	return false
}

func isASCIIAlphaNum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

// SanitizeTraceForEvidence deep-clones, redacts secrets, and strips any event
// or text carrying GraderVerdictMarkers so verdict prose cannot enter Proposer,
// Composer, or candidate prompts. Returns ok=false if the trace identity itself
// carries a grader verdict marker or if all content was stripped as verdict-only.
func SanitizeTraceForEvidence(tr Trace) (Trace, bool) {
	clean := CloneTrace(tr)
	for _, idField := range []string{clean.ManifestID, clean.TaskID, clean.CandidateID, clean.RunID, clean.RequestFingerprint, clean.FixtureHash} {
		if _, found := ContainsGraderVerdict(idField); found {
			return Trace{}, false
		}
	}
	hadEvents := len(clean.Events) > 0
	hadOutput := strings.TrimSpace(clean.FinalOutput) != ""
	stripped := false

	if len(clean.Events) > 0 {
		kept := make([]TraceEvent, 0, len(clean.Events))
		for _, ev := range clean.Events {
			raw, err := json.Marshal(ev)
			if err != nil {
				stripped = true
				continue
			}
			if _, found := ContainsGraderVerdict(string(raw)); found {
				stripped = true
				continue
			}
			kept = append(kept, ev)
		}
		clean.Events = kept
	}
	if _, found := ContainsGraderVerdict(clean.FinalOutput); found {
		clean.FinalOutput = ""
		stripped = true
	}
	if clean.Error != nil {
		if _, foundCode := ContainsGraderVerdict(clean.Error.Code); foundCode {
			clean.Error = nil
			stripped = true
		} else if _, foundMsg := ContainsGraderVerdict(clean.Error.Message); foundMsg {
			clean.Error = &TraceError{Code: clean.Error.Code, Message: "error details omitted"}
			stripped = true
		}
	}
	if stripped && (hadEvents || hadOutput) && len(clean.Events) == 0 && strings.TrimSpace(clean.FinalOutput) == "" {
		return Trace{}, false
	}
	return clean, true
}

func stripGraderVerdictText(value string) string {
	redacted := redactText(value)
	if _, found := ContainsGraderVerdict(redacted); found {
		return ""
	}
	return redacted
}

// SanitizeTrainingTraces returns deep-cloned, redacted copies of traces that
// belong strictly to non-holdout tasks (checked by both ID and FixtureHash) and
// have all GraderVerdictMarkers safely stripped or dropped.
func SanitizeTrainingTraces(traces []Trace, holdout HoldoutFilter) []Trace {
	if len(traces) == 0 {
		return nil
	}
	out := make([]Trace, 0, len(traces))
	for _, tr := range traces {
		if holdout.MatchesTrace(tr) {
			continue
		}
		clean, ok := SanitizeTraceForEvidence(tr)
		if !ok {
			continue
		}
		out = append(out, clean)
	}
	return out
}

// SanitizeTrainingEvaluation strips every holdout case (by Holdout flag,
// FixtureID, TaskID, and FixtureHash), removes grader verdict markers from
// training traces/errors, and recomputes summary counts over training cases only.
func SanitizeTrainingEvaluation(eval *Evaluation, holdout HoldoutFilter) *Evaluation {
	if eval == nil {
		return nil
	}
	clean := &Evaluation{
		CandidateID: stripGraderVerdictText(eval.CandidateID),
		Cases:       make([]CaseResult, 0, len(eval.Cases)),
	}
	for _, cr := range eval.Cases {
		if holdout.MatchesCase(cr) {
			continue
		}
		if _, found := ContainsGraderVerdict(cr.CandidateID); found {
			continue
		}
		if _, found := ContainsGraderVerdict(cr.FixtureID); found {
			continue
		}
		cleanTrace, ok := SanitizeTraceForEvidence(cr.Trace)
		if !ok {
			continue
		}
		cleanErr := redactText(cr.Error)
		if _, found := ContainsGraderVerdict(cleanErr); found {
			cleanErr = "error details omitted"
		}
		clean.Cases = append(clean.Cases, CaseResult{
			CandidateID: redactText(cr.CandidateID),
			FixtureID:   redactText(cr.FixtureID),
			Holdout:     false,
			Trace:       cleanTrace,
			Error:       cleanErr,
		})
	}
	clean.Summary = EvaluationSummary{
		CandidateID: clean.CandidateID,
		Total:       len(clean.Cases),
	}
	for _, cr := range clean.Cases {
		if cr.Error == "" {
			clean.Summary.Completed++
		} else {
			clean.Summary.Errors++
		}
	}
	return clean
}

func assertNoGraderVerdictsInPayload(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("encode evidence payload: %w", err)
	}
	return AssertNoGraderVerdicts(string(raw))
}

func fixtureSliceDigest(fixtures []Fixture) string {
	raw, _ := json.Marshal(fixtures)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
