package roleplay

import (
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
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
	ID             string       `json:"id"`
	Character      string       `json:"character"`
	CharacterName  string       `json:"characterName"`
	ReaderIdentity string       `json:"readerIdentity,omitempty"`
	Label          string       `json:"label"`
	Prompt         string       `json:"prompt"`
	Opening        string       `json:"opening"`
	Disposition    string       `json:"disposition"`
	Situation      string       `json:"situation"`
	Goal           string       `json:"goal"`
	Hesitation     string       `json:"hesitation"`
	Knowledge      []Knowledge  `json:"knowledge"`
	Evidence       []Evidence   `json:"evidence"`
	Predictions    []Prediction `json:"predictions,omitempty"`
}

type Entry struct {
	ID             string `json:"id"`
	Character      string `json:"character"`
	CharacterName  string `json:"characterName"`
	ReaderIdentity string `json:"readerIdentity,omitempty"`
	Label          string `json:"label"`
	Prompt         string `json:"prompt"`
}

func (s Scene) Entry() Entry {
	return Entry{s.ID, s.Character, s.CharacterName, s.ReaderIdentity, s.Label, s.Prompt}
}

type Knowledge struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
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

type Commentary struct {
	Text     string     `json:"text"`
	Evidence []Evidence `json:"evidence"`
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
		if anchor.Chapter != chapter || strings.TrimSpace(anchor.Label) == "" || !safeEvidenceURL(anchor.URL) {
			continue
		}
		visible = append(visible, anchor)
	}
	return visible
}

func safeEvidenceURL(raw string) bool {
	if strings.Contains(raw, "\\") || strings.HasPrefix(raw, "//") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil {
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
		result.Commentary[i].Evidence = p.ReaderEvidence(result.Commentary[i].Evidence)
	}
	for i := range result.Followups {
		result.Followups[i].Evidence = p.ReaderEvidence(result.Followups[i].Evidence)
	}
	return result
}
