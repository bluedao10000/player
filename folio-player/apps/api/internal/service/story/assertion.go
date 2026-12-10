// Package story manages evidence-backed interpretations and facts for a published edition.
package story

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

type Ref struct {
	Chapter string `json:"chapter"`
	Key     string `json:"key"`
	Digest  string `json:"digest"`
}

type Provenance struct {
	Source        string `json:"source"`
	Model         string `json:"model,omitempty"`
	PromptVersion string `json:"promptVersion,omitempty"`
}

// Link identifies a specific published endpoint and the supporting passage
// for this directed narrative or relationship claim.
type Link struct {
	Kind     string `json:"kind"`
	Key      string `json:"key"`
	ID       int64  `json:"id"`
	Evidence Ref    `json:"evidence"`
}

type Assertion struct {
	ID                 int64          `json:"id,omitempty"`
	Work               string         `json:"work"`
	Version            int64          `json:"version"`
	Key                string         `json:"key"`
	Domain             string         `json:"domain"`
	Subject            string         `json:"subject"`
	Predicate          string         `json:"predicate"`
	Object             string         `json:"object,omitempty"`
	Text               string         `json:"text"`
	AssertionType      string         `json:"assertionType"`
	Confidence         float64        `json:"confidence"`
	StoryFrom          *int           `json:"storyFrom,omitempty"`
	StoryTo            *int           `json:"storyTo,omitempty"`
	NarrativeOrder     *int           `json:"narrativeOrder,omitempty"`
	ReleaseOrder       *int           `json:"releaseOrder,omitempty"`
	Evidence           []Ref          `json:"evidence"`
	Reveal             Ref            `json:"reveal"`
	Awareness          map[string]Ref `json:"awareness,omitempty"`
	AwarenessStoryFrom map[string]int `json:"awarenessStoryFrom,omitempty"`
	Links              []Link         `json:"links,omitempty"`
	Provenance         Provenance     `json:"provenance"`
	Supersedes         int64          `json:"supersedes,omitempty"`
}

var token = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,149}$`)
var hash = regexp.MustCompile(`^[a-f0-9]{64}$`)

func Digest(text, source string) string {
	b := sha256.Sum256([]byte(text + "\x00" + source))
	return hex.EncodeToString(b[:])
}

func (r Ref) valid() bool {
	if !token.MatchString(r.Chapter) || !hash.MatchString(r.Digest) {
		return false
	}
	key, ok := strings.CutPrefix(r.Key, "evidence/")
	if !ok {
		return false
	}
	key = strings.TrimPrefix(key, "block/")
	return token.MatchString(key)
}

func (a Assertion) validate() error {
	if a.ID != 0 || a.Version < 1 || a.Supersedes < 0 || !token.MatchString(a.Work) || !token.MatchString(a.Key) ||
		!token.MatchString(a.Subject) || !token.MatchString(a.Predicate) || (a.Object != "" && !token.MatchString(a.Object)) {
		return errors.New("invalid assertion identity")
	}
	if !slices.Contains([]string{"work", "character", "relationship", "world", "event", "narrative", "timeline", "style", "media"}, a.Domain) ||
		!slices.Contains([]string{"fact", "interpretation", "hypothesis", "reader_theory", "generated_content"}, a.AssertionType) {
		return errors.New("unknown assertion domain or type")
	}
	if strings.TrimSpace(a.Text) == "" || utf8.RuneCountInString(a.Text) > 1200 || a.Confidence < 0 || a.Confidence > 1 || math.IsNaN(a.Confidence) ||
		(a.StoryFrom != nil && a.StoryTo != nil && *a.StoryFrom > *a.StoryTo) ||
		(a.NarrativeOrder != nil && *a.NarrativeOrder < 0) || (a.ReleaseOrder != nil && *a.ReleaseOrder < 0) {
		return errors.New("invalid assertion text, confidence or time")
	}
	p := a.Provenance
	if strings.TrimSpace(p.Source) == "" || len(p.Source) > 2048 || len(p.Model) > 256 || len(p.PromptVersion) > 256 ||
		((strings.TrimSpace(p.Model) == "") != (strings.TrimSpace(p.PromptVersion) == "")) {
		return errors.New("supply a source and, for model candidates, both model and prompt version")
	}
	if a.Domain == "relationship" && (a.Object == "" || a.Subject == a.Object) {
		return errors.New("a relationship needs two distinct characters")
	}
	if len(a.Evidence) == 0 || len(a.Evidence) > 8 || len(a.Awareness) > 24 || !a.Reveal.valid() {
		return errors.New("provide 1–8 supporting passages, an audience reveal and up to 24 character awareness entries")
	}
	seen := make(map[Ref]bool)
	for _, r := range a.Evidence {
		if !r.valid() || seen[r] {
			return errors.New("invalid or duplicate evidence")
		}
		seen[r] = true
	}
	for person, r := range a.Awareness {
		if !token.MatchString(person) || !r.valid() {
			return fmt.Errorf("invalid awareness reference for %q", person)
		}
	}
	for person := range a.AwarenessStoryFrom {
		if _, ok := a.Awareness[person]; !ok {
			return fmt.Errorf("missing awareness evidence for story time of %q", person)
		}
	}
	if len(a.Links) > 8 {
		return errors.New("at most eight directed links per assertion")
	}
	unique := map[[2]string]bool{}
	for _, l := range a.Links {
		edge := [2]string{l.Kind, l.Key}
		if !slices.Contains([]string{"cause", "effect", "setup", "payoff", "trigger"}, l.Kind) || !token.MatchString(l.Key) ||
			l.Key == a.Key || l.ID <= 0 || !seen[l.Evidence] || unique[edge] {
			return errors.New("provide a distinct directed link, exact endpoint revision and supporting evidence")
		}
		unique[edge] = true
	}
	return nil
}
