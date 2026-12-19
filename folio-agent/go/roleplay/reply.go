package roleplay

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

type Mood string

const (
	MoodCalm      Mood = "calm"
	MoodGuarded   Mood = "guarded"
	MoodWavering  Mood = "wavering"
	MoodFlustered Mood = "flustered"
	MoodWarm      Mood = "warm"
	MoodSharp     Mood = "sharp"
)

func (m Mood) Valid() bool {
	switch m {
	case MoodCalm, MoodGuarded, MoodWavering, MoodFlustered, MoodWarm, MoodSharp:
		return true
	}
	return false
}

type reply struct {
	Mood Mood   `json:"mood"`
	Cue  string `json:"cue"`
	Line string `json:"line"`
}

func parseReply(raw string, samples, recentCues []string) (reply, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) >= 6 && strings.HasPrefix(raw, "```") && strings.HasSuffix(raw, "```") {
		raw = strings.TrimSpace(raw[3 : len(raw)-3])
		if len(raw) >= 4 && strings.EqualFold(raw[:4], "json") {
			raw = strings.TrimSpace(raw[4:])
		}
	}

	var r reply
	switch {
	case strings.HasPrefix(raw, "{") && json.Valid([]byte(raw)):
		// A wrong type in an optional field must not discard a valid line.
		_ = json.Unmarshal([]byte(raw), &r)
	case strings.HasPrefix(raw, `"`) && json.Valid([]byte(raw)):
		_ = json.Unmarshal([]byte(raw), &r.Line)
	default:
		r.Line = raw
	}
	r.Line, r.Cue = strings.TrimSpace(r.Line), strings.TrimSpace(r.Cue)
	if r.Line == "" || utf8.RuneCountInString(r.Line) > 2400 {
		return reply{}, errors.New("invalid roleplay reply")
	}
	if !r.Mood.Valid() {
		r.Mood = MoodCalm
	}
	line, cue := normalizeSample(r.Line), normalizeSample(r.Cue)
	for _, sample := range samples {
		text := normalizeSample(sample)
		size := utf8.RuneCountInString(text)
		if (size >= 3 && (line == text || cue == text)) ||
			(size >= 6 && (strings.Contains(line, text) || strings.Contains(cue, text))) {
			return reply{}, errors.New("roleplay reply repeated private voice material")
		}
	}
	if utf8.RuneCountInString(r.Cue) > 40 || strings.ContainsAny(r.Cue, "\r\n") {
		r.Cue = ""
	}
	if repeatedCue(r.Cue, recentCues) {
		r.Cue = ""
	}
	return r, nil
}

func repeatedCue(value string, recentCues []string) bool {
	if len(recentCues) == 0 || value == "" {
		return false
	}
	cue := normalizeSample(value)
	for _, previous := range recentCues {
		if cue == normalizeSample(previous) {
			return true
		}
	}
	return false
}
