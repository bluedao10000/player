package exploration

import (
	"encoding/json"
	"fmt"
	"folio.local/apps/agent/companion"
	"net/url"
	"strings"
	"unicode/utf8"
)

type Position struct {
	Kind    string `json:"kind"`
	Chapter string `json:"chapter"`
	Scene   string `json:"scene"`
	Anchor  string `json:"reading_anchor"`
}
type EpisodeIndex struct {
	Chapter string `json:"chapter"`
	Episode *int   `json:"episode,omitempty"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
}
type Context struct {
	Title           string                  `json:"title"`
	Edition         string                  `json:"edition"`
	Intro           string                  `json:"intro"`
	Position        Position                `json:"position"`
	Base            *companion.Base         `json:"base,omitempty"`
	Index           []EpisodeIndex          `json:"episode_index,omitempty"`
	Episodes        []companion.EpisodePack `json:"episode_packs,omitempty"`
	Focus           json.RawMessage         `json:"focused_scene,omitempty"`
	Passages        []Reference             `json:"public_passages,omitempty"`
	Sources         []Reference             `json:"references,omitempty"`
	Visibility      Visibility              `json:"-"`
	AskedQuestions  []string                `json:"-"`
	History         []HistoryEntry          `json:"history,omitempty"`
	PackMiss        bool                    `json:"pack_miss"`
	OmittedPassages int                     `json:"omitted_passages,omitempty"`
}
type Reference struct {
	Ref      string `json:"source_ref,omitempty"`
	Citation string `json:"citation"`
	Card     Card   `json:"material"`
}

type CardLink struct {
	Kind       string `json:"kind"`
	TargetID   string `json:"targetId"`
	EvidenceID string `json:"evidenceId"`
}

type Card struct {
	KnowledgeScope string     `json:"knowledgeScope,omitempty"`
	Links          []CardLink `json:"links,omitempty"`
	Perspective    string     `json:"perspective,omitempty"`
	Subject        string     `json:"subject,omitempty"`
	Object         string     `json:"object,omitempty"`

	Domain         string   `json:"domain,omitempty"`
	Predicate      string   `json:"predicate,omitempty"`
	AssertionType  string   `json:"assertionType,omitempty"`
	EvidenceIDs    []string `json:"evidenceIds,omitempty"`
	Confidence     *float64 `json:"confidence,omitempty"`
	StoryFrom      *int     `json:"storyFrom,omitempty"`
	StoryTo        *int     `json:"storyTo,omitempty"`
	NarrativeOrder *int     `json:"narrativeOrder,omitempty"`
	ReleaseOrder   *int     `json:"releaseOrder,omitempty"`

	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Title       string `json:"title"`
	Text        string `json:"text"`
	Href        string `json:"href"`
	Source      string `json:"source"`
	Position    int    `json:"position,omitempty"`
	Image       string `json:"image,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	RetrievedAt string `json:"retrievedAt,omitempty"`
}

func (c *Context) AddReference(ref string, card Card) Reference {
	for _, r := range c.Sources {
		if r.Card.ID == card.ID && r.Ref == ref {
			return r
		}
	}
	r := Reference{Ref: ref, Citation: fmt.Sprintf("c%d", len(c.Sources)+1), Card: card}
	c.Sources = append(c.Sources, r)
	return r
}

func SafeLink(href string) string {
	u, err := url.Parse(href)
	if err != nil || u.User != nil || strings.ContainsAny(href, "\\<>\r\n\t") {
		return ""
	}
	if u.Scheme == "https" && u.Hostname() != "" || u.Scheme == "" && u.Host == "" && strings.HasPrefix(href, "/") && !strings.HasPrefix(href, "//") {
		return href
	}
	return ""
}

func lengthMatch(text, value string) bool {
	value = strings.TrimSpace(value)
	return utf8.RuneCountInString(value) >= 2 && strings.Contains(strings.ToLower(text), strings.ToLower(value))
}
