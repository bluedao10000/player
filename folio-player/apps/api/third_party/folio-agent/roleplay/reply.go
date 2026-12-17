package roleplay

import (
	"encoding/json"
	"errors"
	"regexp"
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

// These broad classes catch paraphrases that exact comparison misses.
// Only consecutive performances count. A blank cue breaks the streak.
var cueKinds = []struct {
	name    string
	pattern *regexp.Regexp
}{
	{"视线", regexp.MustCompile(`(?i)目光|视线|眼神|抬眼|垂眸|眨眼|瞥|眼睛|眼帘|\bgaze|\bglance|\beyes?\b`)},
	{"手部", regexp.MustCompile(`(?i)指尖|指腹|指节|手指|手背|掌心|手腕|拇指|食指|指头|手掌|手心|手肘|双手|finger|thumb|wrist|palm`)},
	{"姿态", regexp.MustCompile(`(?i)侧身|转身|俯身|退开|后退|半步|靠近|低头|抬头|偏头|\blean|shrug|step back`)},
	{"停顿呼吸", regexp.MustCompile(`(?i)呼吸|吸气|吐气|叹气|叹息|停了|顿了|停顿|半拍|breath|sigh|paus`)},
	{"物件操作", regexp.MustCompile(`(?i)推开|移开|放下|扶正|轻推|轻放|挪开|拉开|摆正|摊开|压平|推了|拨动|拿起|放回|set down|push|slide`)},
}

func cueKind(cue string) string {
	for _, kind := range cueKinds {
		if kind.pattern.MatchString(cue) {
			return kind.name
		}
	}
	return ""
}

// Called newest first, before RecentCues is put in chronological order.
func (c *conversation) recordCue(distance int, cue string) {
	if cue == "" {
		return
	}
	if distance == 2 && len(c.RecentCues) == 1 {
		if kind := cueKind(cue); kind != "" && kind == cueKind(c.RecentCues[0]) {
			c.avoidCueKind = kind
		}
	}
	c.RecentCues = append(c.RecentCues, cue)
}

func (c conversation) cueDirection() string {
	if c.avoidCueKind != "" {
		return "\n前两轮连续用了" + c.avoidCueKind + "类动作，本轮避开此类，优先让 cue 留空。"
	}
	if c.cueCount >= 4 {
		return "\n最近动作较密。若动作只陪衬台词就省略，兑现暗号、交接或改变站位仍可写。"
	}
	return ""
}

func (c conversation) repeatedCueKind(cue string) bool {
	return c.avoidCueKind != "" && cueKind(cue) == c.avoidCueKind
}
