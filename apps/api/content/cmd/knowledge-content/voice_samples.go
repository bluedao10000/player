package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio.local/apps/agent/roleplay"
)

var voiceAnchor = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$`)

type voiceLine struct {
	Character string `json:"character"`
	Source    string `json:"source"`
	Text      string `json:"text"`
}

func voiceSamples(args []string, in io.Reader, out io.Writer) error {
	if len(args) != 4 || !roleplay.ValidSlug(args[0]) || !roleplay.ValidSlug(args[1]) || !roleplay.ValidSlug(args[2]) {
		return errors.New("usage: knowledge-content voice-samples WORK CHAPTER CHARACTER FILE")
	}
	if args[3] != "-" {
		file, err := os.Open(args[3])
		if err != nil {
			return err
		}
		defer file.Close()
		in = file
	}
	voice, err := selectVoiceSamples(in, args[0], args[1], args[2])
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(out)
	encoder.SetIndent("", "  ")
	return encoder.Encode(voice)
}

func selectVoiceSamples(in io.Reader, work, chapter, character string) (roleplay.Voice, error) {
	var transcript struct {
		Locale   string                     `json:"locale"`
		Cast     []struct{ ID string }      `json:"cast"`
		Episodes map[string]json.RawMessage `json:"episodes"`
	}
	body, err := readEditorJSON(in)
	if err != nil {
		return roleplay.Voice{}, err
	}
	if err := json.Unmarshal(body, &transcript); err != nil {
		return roleplay.Voice{}, err
	}
	script := voiceScript(transcript.Locale)
	if script == nil {
		return roleplay.Voice{}, fmt.Errorf("unsupported transcript locale %q", transcript.Locale)
	}
	cast := make(map[string]bool, len(transcript.Cast))
	for _, actor := range transcript.Cast {
		if !roleplay.ValidSlug(actor.ID) || cast[actor.ID] {
			return roleplay.Voice{}, errors.New("transcript cast needs unique character IDs")
		}
		cast[actor.ID] = true
	}
	if !cast[character] {
		return roleplay.Voice{}, fmt.Errorf("character %q is missing from the transcript cast", character)
	}
	raw := transcript.Episodes[chapter]
	if raw == nil {
		return roleplay.Voice{}, fmt.Errorf("chapter %q is missing from the transcript", chapter)
	}
	var episode struct {
		Lines []voiceLine `json:"onRecordBeforeChat"`
	}
	if err := json.Unmarshal(raw, &episode); err != nil {
		return roleplay.Voice{}, err
	}
	key := func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}
	path := "/work/" + work + "/chapter/" + chapter
	seen := make(map[[2]string]bool)
	var candidates []roleplay.VoiceSample
	var otherLines []string
	for i, line := range episode.Lines {
		if strings.TrimSpace(line.Text) == "" || strings.TrimSpace(line.Source) == "" {
			continue
		}
		if !cast[line.Character] {
			return roleplay.Voice{}, fmt.Errorf("line %d has a speaker outside the transcript cast", i+1)
		}
		sourcePath, fragment, _ := strings.Cut(line.Source, "#")
		if sourcePath != path || !voiceAnchor.MatchString(fragment) {
			return roleplay.Voice{}, fmt.Errorf("line %d needs a source anchor in %s", i+1, path)
		}
		if utf8.RuneCountInString(line.Text) > 160 || strings.IndexFunc(line.Text, unicode.IsControl) >= 0 ||
			strings.IndexFunc(line.Text, script) < 0 {
			return roleplay.Voice{}, fmt.Errorf("line %d needs short, single-line speech in %s", i+1, transcript.Locale)
		}
		speakerLine := [2]string{line.Character, strings.Map(key, line.Text)}
		if seen[speakerLine] {
			continue
		}
		seen[speakerLine] = true
		if line.Character == character {
			candidates = append(candidates, roleplay.VoiceSample{Text: line.Text, Chapter: chapter, Source: line.Source})
		} else {
			otherLines = append(otherLines, line.Text)
		}
	}
	voice := roleplay.Voice{Locale: transcript.Locale, Samples: rankVoiceSamples(candidates, otherLines, transcript.Locale)}
	if err := voice.Validate(chapter); err != nil {
		return roleplay.Voice{}, err
	}
	return voice, nil
}

func voiceScript(locale string) func(rune) bool {
	switch locale {
	case "zh-CN":
		return func(r rune) bool { return unicode.Is(unicode.Han, r) }
	case "en":
		return func(r rune) bool { return unicode.Is(unicode.Latin, r) }
	case "ja":
		return func(r rune) bool { return unicode.In(r, unicode.Hiragana, unicode.Katakana, unicode.Han) }
	case "ko":
		return func(r rune) bool { return unicode.Is(unicode.Hangul, r) }
	default:
		return nil
	}
}

func rankVoiceSamples(candidates []roleplay.VoiceSample, others []string, locale string) []roleplay.VoiceSample {
	const maxSamples = 5
	if len(candidates) <= maxSamples {
		return candidates
	}
	selfCount, otherCount := map[string]int{}, map[string]int{}
	phrases := make([]map[string]bool, len(candidates))
	for i, sample := range candidates {
		phrases[i] = voicePhrases(sample.Text, locale)
		for phrase := range phrases[i] {
			selfCount[phrase]++
		}
	}
	for _, line := range others {
		for phrase := range voicePhrases(line, locale) {
			otherCount[phrase]++
		}
	}
	type scored struct{ index, score int }
	ranked := make([]scored, len(candidates))
	for i, line := range phrases {
		ranked[i].index = i
		for phrase := range line {
			if selfCount[phrase] >= 2 {
				// Compare the two fractions without rounding. A cue must recur in distinct lines.
				weight := selfCount[phrase]*max(1, len(others)) - otherCount[phrase]*len(candidates)
				ranked[i].score = max(ranked[i].score, weight)
			}
		}
	}
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].score > ranked[j].score })
	ranked = ranked[:maxSamples]
	// Keep selected samples in transcript order for review.
	sort.Slice(ranked, func(i, j int) bool { return ranked[i].index < ranked[j].index })
	selected := make([]roleplay.VoiceSample, 0, maxSamples)
	for _, item := range ranked {
		selected = append(selected, candidates[item.index])
	}
	return selected
}

func voicePhrases(line, locale string) map[string]bool {
	result := make(map[string]bool)
	line = strings.ToLower(strings.ReplaceAll(line, "’", "'"))
	segments := strings.FieldsFunc(line, func(r rune) bool { return unicode.IsPunct(r) && r != '\'' })
	for _, segment := range segments {
		units := strings.FieldsFunc(segment, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '\'' })
		limit, separator := 2, " "
		if locale == "zh-CN" || locale == "ja" {
			units = strings.Split(strings.Join(units, ""), "")
			limit, separator = 3, ""
		}
		for n := 1; n <= min(limit, len(units)); n++ {
			result[strings.Join(units[:n], separator)] = true
			result[strings.Join(units[len(units)-n:], separator)] = true
		}
	}
	return result
}
