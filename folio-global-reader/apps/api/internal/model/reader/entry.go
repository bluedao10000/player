package reader

import (
	"regexp"
	"unicode/utf8"

	"golang.org/x/text/language"
)

var chapterPath = regexp.MustCompile("^/(story/[a-z0-9-]+|work/[a-z0-9-]+/chapter/[a-z0-9-]+)$")
var paragraph = regexp.MustCompile("^[a-zA-Z0-9_-]{0,160}$")

type Entry struct {
	Href        string        `json:"href"`
	Title       string        `json:"title"`
	Work        string        `json:"work"`
	RecordedAt  int64         `json:"recordedAt"`
	Percent     int           `json:"percent"`
	Anchor      string        `json:"anchor"`
	Excerpt     string        `json:"excerpt"`
	TitleLang   string        `json:"titleLang,omitempty"`
	WorkLang    string        `json:"workLang,omitempty"`
	ExcerptLang string        `json:"excerptLang,omitempty"`
	Localized   *PositionText `json:"localized,omitempty"`
}

type PositionText struct {
	Title       string `json:"title"`
	Work        string `json:"work"`
	Excerpt     string `json:"excerpt"`
	TitleLang   string `json:"titleLang"`
	WorkLang    string `json:"workLang"`
	ExcerptLang string `json:"excerptLang"`
}

// WithLocalizedText selects the attributed display strings. Older servers
// ignore this input and persist the source strings already present in Entry.
func (e Entry) WithLocalizedText() Entry {
	if text := e.Localized; text != nil {
		e.Title, e.Work, e.Excerpt = text.Title, text.Work, text.Excerpt
		e.TitleLang, e.WorkLang, e.ExcerptLang = text.TitleLang, text.WorkLang, text.ExcerptLang
		e.Localized = nil
	}
	return e
}

func validLanguage(tag string) bool {
	if tag == "" {
		return true
	}
	parsed, err := language.Parse(tag)
	return len(tag) <= 255 && err == nil && parsed.String() == tag
}

func (e Entry) Valid() bool {
	if text := e.Localized; text != nil &&
		(text.TitleLang == "" || text.WorkLang == "" || text.ExcerptLang == "" || !e.WithLocalizedText().Valid()) {
		return false
	}
	return len(e.Href) <= 600 && chapterPath.MatchString(e.Href) &&
		e.Title != "" && utf8.RuneCountInString(e.Title) <= 512 &&
		e.Work != "" && utf8.RuneCountInString(e.Work) <= 512 &&
		e.RecordedAt >= 0 && e.Percent >= 0 && e.Percent <= 100 &&
		paragraph.MatchString(e.Anchor) && utf8.RuneCountInString(e.Excerpt) <= 200 &&
		validLanguage(e.TitleLang) && validLanguage(e.WorkLang) && validLanguage(e.ExcerptLang)
}
