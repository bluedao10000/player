package suggestions

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
)

const (
	PolicyVersion = "v1"

	DefaultMarket = "cn"
	DefaultLocale = "zh-CN"

	MaxCharacterTopics = 4
	MaxSceneOpeners    = 3
	MaxRoleplayNext    = 2
)

type TaskKind string

const (
	TaskCharacterTopics TaskKind = "character_topics"
	TaskSceneOpeners    TaskKind = "scene_openers"
	TaskRoleplayNext    TaskKind = "roleplay_next"
)

func (k TaskKind) MaxItems() int {
	switch k {
	case TaskCharacterTopics:
		return MaxCharacterTopics
	case TaskSceneOpeners:
		return MaxSceneOpeners
	case TaskRoleplayNext:
		return MaxRoleplayNext
	default:
		return 0
	}
}

type Material struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Text string `json:"text"`
}

type Candidate struct {
	Text   string   `json:"text"`
	RefIDs []string `json:"refIds"`
}

type Result struct {
	Items          []Candidate    `json:"items,omitempty"`
	Suggestions    []string       `json:"suggestions"`
	RawCount       int            `json:"rawCount"`
	DroppedReasons map[string]int `json:"droppedReasons,omitempty"`
	MissingReason  string         `json:"missingReason,omitempty"`
}

type Model interface {
	Generate(ctx context.Context, instructions, prompt string) (string, error)
}

type ModelFunc func(ctx context.Context, instructions, prompt string) (string, error)

func (f ModelFunc) Generate(ctx context.Context, instructions, prompt string) (string, error) {
	return f(ctx, instructions, prompt)
}

type CharacterAppearance struct {
	Slug  string `json:"slug"`
	Label string `json:"label,omitempty"`
	Title string `json:"title,omitempty"`
	Intro string `json:"intro,omitempty"`
}

type CharacterScenePreview struct {
	Slug  string `json:"slug"`
	Title string `json:"title,omitempty"`
	Place string `json:"place,omitempty"`
}

// CharacterInput holds strictly public profile materials for character_topics.
// It never includes private prompts, hidden goals, or any personal conversation.
type CharacterInput struct {
	Market        string                  `json:"market"`
	Locale        string                  `json:"locale"`
	WorkSlug      string                  `json:"workSlug"`
	WorkTitle     string                  `json:"workTitle"`
	CharacterSlug string                  `json:"characterSlug"`
	CharacterName string                  `json:"characterName"`
	Role          string                  `json:"role,omitempty"`
	Intro         string                  `json:"intro,omitempty"`
	Appearances   []CharacterAppearance   `json:"appearances,omitempty"`
	ScenePreviews []CharacterScenePreview `json:"scenePreviews,omitempty"`
	PublicFacts   []string                `json:"publicFacts,omitempty"`
}

func (in CharacterInput) normalizedLocale() string {
	if s := strings.TrimSpace(in.Locale); s != "" {
		return s
	}
	return DefaultLocale
}

func (in CharacterInput) normalizedMarket() string {
	if s := strings.TrimSpace(in.Market); s != "" {
		return s
	}
	return DefaultMarket
}

func (in CharacterInput) Digest() string {
	payload := struct {
		Market        string                  `json:"market"`
		Locale        string                  `json:"locale"`
		WorkSlug      string                  `json:"workSlug"`
		WorkTitle     string                  `json:"workTitle"`
		CharacterSlug string                  `json:"characterSlug"`
		CharacterName string                  `json:"characterName"`
		Role          string                  `json:"role,omitempty"`
		Intro         string                  `json:"intro,omitempty"`
		Appearances   []CharacterAppearance   `json:"appearances,omitempty"`
		ScenePreviews []CharacterScenePreview `json:"scenePreviews,omitempty"`
		PublicFacts   []string                `json:"publicFacts,omitempty"`
	}{
		Market:        in.normalizedMarket(),
		Locale:        in.normalizedLocale(),
		WorkSlug:      strings.TrimSpace(in.WorkSlug),
		WorkTitle:     strings.TrimSpace(in.WorkTitle),
		CharacterSlug: strings.TrimSpace(in.CharacterSlug),
		CharacterName: strings.TrimSpace(in.CharacterName),
		Role:          strings.TrimSpace(in.Role),
		Intro:         strings.TrimSpace(in.Intro),
		Appearances:   in.Appearances,
		ScenePreviews: in.ScenePreviews,
		PublicFacts:   in.PublicFacts,
	}
	return sha256JSON(payload)
}

// SceneOpenerInput holds strictly whitelisted visible scene materials for scene_openers.
// Private fields (hesitation, privateSubtext, hidden goal, unrevealed inferred knowledge,
// voice.samples, future evidence) must NEVER be passed to the model.
type SceneOpenerInput struct {
	Market            string   `json:"market"`
	Locale            string   `json:"locale"`
	WorkSlug          string   `json:"workSlug"`
	ChapterSlug       string   `json:"chapterSlug"`
	Revision          int64    `json:"revision"`
	SceneID           string   `json:"sceneId"`
	CharacterSlug     string   `json:"characterSlug"`
	CharacterName     string   `json:"characterName"`
	ReaderIdentity    string   `json:"readerIdentity,omitempty"`
	Label             string   `json:"label,omitempty"`
	Opening           string   `json:"opening"`
	Disposition       string   `json:"disposition,omitempty"`
	Situation         string   `json:"situation,omitempty"`
	InteractionHabits []string `json:"interactionHabits,omitempty"`
	PublicKnowledge   []string `json:"publicKnowledge,omitempty"`

	// ForbiddenPrivateTexts are NEVER sent to the model. They are used exclusively
	// by the server-side post-validator to reject accidental private-material leakage.
	ForbiddenPrivateTexts []string `json:"-"`
}

func (in SceneOpenerInput) normalizedLocale() string {
	if s := strings.TrimSpace(in.Locale); s != "" {
		return s
	}
	return DefaultLocale
}

func (in SceneOpenerInput) normalizedMarket() string {
	if s := strings.TrimSpace(in.Market); s != "" {
		return s
	}
	return DefaultMarket
}

func ReaderIdentityClass(identity string) string {
	trimmed := strings.TrimSpace(identity)
	if trimmed == "" {
		return "self"
	}
	sum := sha256.Sum256([]byte(trimmed))
	return "role-" + hex.EncodeToString(sum[:6])
}

func (in SceneOpenerInput) TargetKey() string {
	return strings.TrimSpace(in.ChapterSlug) + "/" + strings.TrimSpace(in.SceneID) + "/" +
		itoa64(in.Revision) + "/" + ReaderIdentityClass(in.ReaderIdentity)
}

func (in SceneOpenerInput) Digest() string {
	payload := struct {
		Market            string   `json:"market"`
		Locale            string   `json:"locale"`
		WorkSlug          string   `json:"workSlug"`
		ChapterSlug       string   `json:"chapterSlug"`
		Revision          int64    `json:"revision"`
		SceneID           string   `json:"sceneId"`
		CharacterSlug     string   `json:"characterSlug"`
		CharacterName     string   `json:"characterName"`
		ReaderIdentity    string   `json:"readerIdentity,omitempty"`
		Label             string   `json:"label,omitempty"`
		Opening           string   `json:"opening"`
		Disposition       string   `json:"disposition,omitempty"`
		Situation         string   `json:"situation,omitempty"`
		InteractionHabits []string `json:"interactionHabits,omitempty"`
		PublicKnowledge   []string `json:"publicKnowledge,omitempty"`
	}{
		Market:            in.normalizedMarket(),
		Locale:            in.normalizedLocale(),
		WorkSlug:          strings.TrimSpace(in.WorkSlug),
		ChapterSlug:       strings.TrimSpace(in.ChapterSlug),
		Revision:          in.Revision,
		SceneID:           strings.TrimSpace(in.SceneID),
		CharacterSlug:     strings.TrimSpace(in.CharacterSlug),
		CharacterName:     strings.TrimSpace(in.CharacterName),
		ReaderIdentity:    strings.TrimSpace(in.ReaderIdentity),
		Label:             strings.TrimSpace(in.Label),
		Opening:           strings.TrimSpace(in.Opening),
		Disposition:       strings.TrimSpace(in.Disposition),
		Situation:         strings.TrimSpace(in.Situation),
		InteractionHabits: in.InteractionHabits,
		PublicKnowledge:   in.PublicKnowledge,
	}
	return sha256JSON(payload)
}

type DialogueTurn struct {
	ReaderLine      string `json:"readerLine"`
	CharacterAnswer string `json:"characterAnswer"`
	Mood            string `json:"mood,omitempty"`
	Cue             string `json:"cue,omitempty"`
}

// RoleplayNextInput holds strictly visible scene framing and recent accepted dialogue
// for on-demand roleplay_next suggestions. Unsent drafts, unchosen suggestions,
// failed attempts, replaced (pre-reroll) replies, and private scene notes must NEVER appear here.
type RoleplayNextInput struct {
	Locale            string         `json:"locale"`
	CharacterName     string         `json:"characterName"`
	ReaderIdentity    string         `json:"readerIdentity,omitempty"`
	Opening           string         `json:"opening,omitempty"`
	Disposition       string         `json:"disposition,omitempty"`
	Situation         string         `json:"situation,omitempty"`
	InteractionHabits []string       `json:"interactionHabits,omitempty"`
	AddressRequest    string         `json:"addressRequest,omitempty"`
	Boundaries        []string       `json:"boundaries,omitempty"`
	PriorTurns        []DialogueTurn `json:"priorTurns,omitempty"`
	LastTurn          DialogueTurn   `json:"lastTurn"`

	// ForbiddenPrivateTexts are NEVER sent to the model; used only by post-validation.
	ForbiddenPrivateTexts []string `json:"-"`
}

func (in RoleplayNextInput) normalizedLocale() string {
	if s := strings.TrimSpace(in.Locale); s != "" {
		return s
	}
	return DefaultLocale
}

func sha256JSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func itoa64(n int64) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
