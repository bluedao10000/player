package roleplay

import (
	"errors"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var ErrPublicationUnavailable = errors.New("roleplay publication unavailable")

var slugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,159}$`)

func ValidSlug(value string) bool { return slugPattern.MatchString(value) }

type Publication struct {
	Title     string               `json:"title,omitempty"`
	Work      string               `json:"work"`
	Chapter   string               `json:"chapter"`
	Episode   int                  `json:"episode"`
	Revision  int64                `json:"revision"`
	Regions   map[string]time.Time `json:"regions"`
	Scenes    []Scene              `json:"scenes"`
	Editorial Editorial            `json:"editorial"`
}

type Scene struct {
	ID                string          `json:"id"`
	Character         string          `json:"character"`
	CharacterName     string          `json:"characterName"`
	ReaderIdentity    string          `json:"readerIdentity,omitempty"`
	Label             string          `json:"label"`
	Prompt            string          `json:"prompt"`
	Opening           string          `json:"opening"`
	Disposition       string          `json:"disposition"`
	Situation         string          `json:"situation"`
	Goal              string          `json:"goal"`
	Hesitation        string          `json:"hesitation"`
	Knowledge         []Knowledge     `json:"knowledge"`
	Evidence          []Evidence      `json:"evidence"`
	Predictions       []Prediction    `json:"predictions,omitempty"`
	Voice             *Voice          `json:"voice,omitempty"`
	Interaction       Interaction     `json:"interaction,omitempty"`
	InteractionHabits []string        `json:"interactionHabits,omitempty"`
	UnlockTurns       int             `json:"unlockTurns,omitempty"`
	MoodPortraits     map[Mood]string `json:"moodPortraits,omitempty"`
	ReaderStarters    []string        `json:"readerStarters,omitempty"`
}

type Interaction string

const (
	Emotion  Interaction = "emotion"
	Intrigue Interaction = "intrigue"
)

type Voice struct {
	Locale       string        `json:"locale"`
	Samples      []VoiceSample `json:"samples"`
	Habits       []string      `json:"habits,omitempty"`
	AvoidPhrases []string      `json:"avoidPhrases,omitempty"`
}

type VoiceSample struct {
	Text    string `json:"text"`
	Chapter string `json:"chapter"`
	Source  string `json:"source"`
}

func spokenLanguage(locale string) string {
	switch locale {
	case "zh-CN":
		return "Simplified Chinese"
	case "en":
		return "English"
	case "ja":
		return "Japanese"
	case "ko":
		return "Korean"
	default:
		return ""
	}
}

func (v Voice) Validate(chapter string) error {
	if spokenLanguage(v.Locale) == "" || len(v.Samples) < 3 || len(v.Samples) > 5 {
		return errors.New("voice needs a supported locale and three to five samples")
	}
	seen := make(map[string]bool, len(v.Samples))
	for i, sample := range v.Samples {
		text := normalizeSample(sample.Text)
		if text == "" || seen[text] || strings.ContainsAny(sample.Text, "\r\n") ||
			utf8.RuneCountInString(sample.Text) > 160 || sample.Chapter != chapter || !safeEvidenceURL(sample.Source, chapter) {
			return fmt.Errorf("voice sample %d needs distinct short text and a source in chapter %q", i+1, chapter)
		}
		seen[text] = true
	}
	for _, note := range slices.Concat(v.Habits, v.AvoidPhrases) {
		if strings.TrimSpace(note) == "" {
			return errors.New("voice habits and phrases must not be blank")
		}
	}
	return nil
}

func normalizeSample(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, text)
}

type Entry struct {
	ID             string          `json:"id"`
	Character      string          `json:"character"`
	CharacterName  string          `json:"characterName"`
	ReaderIdentity string          `json:"readerIdentity,omitempty"`
	Label          string          `json:"label"`
	Prompt         string          `json:"prompt"`
	MoodPortraits  map[Mood]string `json:"moodPortraits,omitempty"`
	ReaderStarters []string        `json:"readerStarters,omitempty"`
}

func (s Scene) Entry() Entry {
	return Entry{
		ID: s.ID, Character: s.Character, CharacterName: s.CharacterName,
		ReaderIdentity: s.ReaderIdentity, Label: s.Label, Prompt: s.Prompt, MoodPortraits: s.MoodPortraits,
		ReaderStarters: slices.Clone(s.ReaderStarters),
	}
}

type Knowledge struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
	// Source names who told the character a heard item.
	Source string `json:"source,omitempty"`
}

type Evidence struct {
	Label   string `json:"label"`
	Chapter string `json:"chapter"`
	Scene   string `json:"scene,omitempty"`
	URL     string `json:"url"`
	Quote   string `json:"quote,omitempty"`
}

type Prediction struct {
	Title        string `json:"title"`
	Support      string `json:"support"`
	Counterpoint string `json:"counterpoint"`
	Watch        string `json:"watch"`
}

type Fact struct {
	Text     string     `json:"text"`
	Evidence []Evidence `json:"evidence"`
}

type CommentaryKind string

const (
	Hype       CommentaryKind = "hype"
	Heartbreak CommentaryKind = "heartbreak"
)

type Commentary struct {
	Text           string         `json:"text"`
	Evidence       []Evidence     `json:"evidence"`
	Kind           CommentaryKind `json:"kind,omitempty"`
	Hook           string         `json:"hook,omitempty"`
	Setup          string         `json:"setup,omitempty"`
	Payoff         string         `json:"payoff,omitempty"`
	Question       string         `json:"question,omitempty"`
	SceneID        string         `json:"sceneId,omitempty"`
	SetupEvidence  []Evidence     `json:"setupEvidence,omitempty"`
	PayoffEvidence []Evidence     `json:"payoffEvidence,omitempty"`
}

type Followup struct {
	Chapter         string      `json:"chapter"`
	Revision        int64       `json:"revision"`
	PredictionIndex int         `json:"predictionIndex"`
	Outcome         string      `json:"outcome"`
	Reason          string      `json:"reason"`
	Evidence        []Evidence  `json:"evidence"`
	Prediction      *Prediction `json:"prediction,omitempty"`
}

type Editorial struct {
	Facts       []Fact       `json:"facts,omitempty"`
	Commentary  []Commentary `json:"commentary,omitempty"`
	Predictions []Prediction `json:"predictions,omitempty"`
	Followups   []Followup   `json:"followups,omitempty"`
}

func (p Publication) Aired(region string, now time.Time) bool {
	aired := p.Regions[region]
	return !aired.IsZero() && !now.Before(aired)
}

func (p Publication) Scene(id string) (Scene, bool) {
	index := slices.IndexFunc(p.Scenes, func(scene Scene) bool { return scene.ID == id })
	if index == -1 {
		return Scene{}, false
	}
	scene := p.Scenes[index]
	if len(scene.Predictions) == 0 {
		scene.Predictions = p.Editorial.Predictions
	}
	return scene, true
}

func PublicEvidence(anchors []Evidence, chapter string) []Evidence {
	visible := make([]Evidence, 0, len(anchors))
	for _, anchor := range anchors {
		if anchor.Chapter != chapter || strings.TrimSpace(anchor.Label) == "" || !safeEvidenceURL(anchor.URL, chapter) {
			continue
		}
		visible = append(visible, anchor)
	}
	return visible
}

func safeEvidenceURL(raw, chapter string) bool {
	if strings.Contains(raw, "\\") || strings.HasPrefix(raw, "//") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || strings.Contains(u.Path, "\\") {
		return false
	}
	parts := strings.Split(strings.TrimPrefix(path.Clean(u.Path), "/"), "/")
	if len(parts) >= 4 && parts[0] == "work" && parts[2] == "chapter" && parts[3] != chapter {
		return false
	}
	if len(parts) == 2 && parts[0] == "story" && parts[1] != chapter {
		return false
	}
	if u.IsAbs() {
		return u.Scheme == "https" && u.Hostname() != ""
	}
	return u.Host == "" && (strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "#"))
}

func (p Publication) ReaderEvidence(anchors []Evidence) []Evidence {
	visible := PublicEvidence(anchors, p.Chapter)
	for i := range visible {
		if strings.HasPrefix(visible[i].URL, "#") {
			visible[i].URL = "/work/" + p.Work + "/chapter/" + p.Chapter + visible[i].URL
		}
	}
	return visible
}

// ReaderEditorial supplies only anchors with a validated URL and an explicit
// chapter boundary. Editing and release preserve the source projection.
func (p Publication) ReaderEditorial() Editorial {
	result := p.Editorial
	result.Facts = slices.Clone(result.Facts)
	result.Commentary = slices.Clone(result.Commentary)
	result.Followups = slices.Clone(result.Followups)
	for i := range result.Facts {
		result.Facts[i].Evidence = p.ReaderEvidence(result.Facts[i].Evidence)
	}
	for i := range result.Commentary {
		source := result.Commentary[i]
		item := Commentary{Text: source.Text, Evidence: p.ReaderEvidence(source.Evidence)}
		if source.Kind == Hype || source.Kind == Heartbreak {
			_, sceneExists := p.Scene(source.SceneID)
			payoff := p.ReaderEvidence(source.PayoffEvidence)
			if sceneExists && len(payoff) > 0 && strings.TrimSpace(source.Hook) != "" &&
				strings.TrimSpace(source.Setup) != "" && strings.TrimSpace(source.Payoff) != "" &&
				strings.TrimSpace(source.Question) != "" {
				item.Kind, item.Hook, item.Setup = source.Kind, source.Hook, source.Setup
				item.Payoff, item.Question, item.SceneID = source.Payoff, source.Question, source.SceneID
				item.SetupEvidence = p.ReaderEvidence(source.SetupEvidence)
				item.PayoffEvidence = payoff
				if len(item.Evidence) == 0 {
					item.Evidence = payoff
				}
			}
		}
		result.Commentary[i] = item
	}
	for i := range result.Followups {
		result.Followups[i].Evidence = p.ReaderEvidence(result.Followups[i].Evidence)
	}
	return result
}
