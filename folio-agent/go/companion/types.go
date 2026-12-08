package companion

import "encoding/json"

type Member struct {
	Chapter      string          `json:"chapter"`
	Episode      *int            `json:"episode"`
	Position     int             `json:"position"`
	AcceptanceID *int64          `json:"acceptanceId"`
	Title        string          `json:"-"`
	Card         json.RawMessage `json:"-"`
}

type Source struct {
	Edition     string `json:"edition"`
	Chapter     string `json:"chapter,omitempty"`
	Scene       string `json:"scene,omitempty"`
	Block       string `json:"block,omitempty"`
	Person      string `json:"person,omitempty"`
	URL         string `json:"url,omitempty"`
	RetrievedAt string `json:"retrieved_at,omitempty"`
	Digest      string `json:"digest"`
	Text        string `json:"text"`
}

type Manifest struct {
	Members       []Member          `json:"members"`
	Sources       map[string]Source `json:"sources"`
	InputDigest   string            `json:"input_digest"`
	Model         string            `json:"model"`
	PromptVersion string            `json:"prompt_version"`
	ModelCalls    int               `json:"model_calls"`
	SourceGaps    []string          `json:"source_gaps,omitempty"`
}

type Fact struct {
	ID         string   `json:"id"`
	Text       string   `json:"text"`
	SourceRefs []string `json:"source_refs"`
}
type ProductionFact struct {
	Fact
	Topic   string `json:"topic"`
	Entity  string `json:"entity"`
	Edition string `json:"edition"`
	AsOf    string `json:"as_of,omitempty"`
}
type Topic struct {
	Question string   `json:"question"`
	ItemIDs  []string `json:"item_ids"`
}
type Character struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Aliases       []string `json:"aliases"`
	PairNames     []string `json:"pair_names"`
	Facets        []Fact   `json:"facets"`
	Contrast      []Fact   `json:"contrast"`
	SpeakingStyle string   `json:"speaking_style"`
	PortraitRef   string   `json:"portrait_ref,omitempty"`
}
type Predecessor struct {
	EditionID     string `json:"edition_id"`
	Season        string `json:"season"`
	Context       []Fact `json:"context"`
	Relationships []Fact `json:"relationships"`
}
type Base struct {
	Pitch             []Fact           `json:"pitch"`
	Tone              string           `json:"tone"`
	WorldHooks        []Fact           `json:"world_hooks"`
	Predecessors      []Predecessor    `json:"predecessors"`
	Characters        []Character      `json:"characters"`
	HighlightEpisodes []string         `json:"highlight_episodes"`
	Production        []ProductionFact `json:"production"`
	Applicability     string           `json:"applicability"`
	Topics            []Topic          `json:"topics"`
}
type ChainLink struct {
	ID          string   `json:"id"`
	Cause       string   `json:"cause"`
	Action      string   `json:"action"`
	Consequence string   `json:"consequence"`
	SourceRefs  []string `json:"source_refs"`
}
type Scene struct {
	ID         string   `json:"id"`
	SceneRef   string   `json:"scene_ref,omitempty"`
	Action     string   `json:"action"`
	Expression string   `json:"expression,omitempty"`
	Quote      string   `json:"quote,omitempty"`
	Reading    string   `json:"reading,omitempty"`
	SourceRefs []string `json:"source_refs"`
}
type Clue struct {
	ID              string   `json:"id"`
	Detail          string   `json:"detail"`
	Echo            string   `json:"echo,omitempty"`
	CoreMysteryNote string   `json:"core_mystery_note,omitempty"`
	SourceRefs      []string `json:"source_refs"`
}
type Episode struct {
	Summary    string      `json:"summary"`
	Entities   []string    `json:"entities"`
	SearchTags []string    `json:"search_tags"`
	Body       EpisodeBody `json:"body"`
}
type EpisodeBody struct {
	Chain     []ChainLink `json:"chain"`
	Scenes    []Scene     `json:"scenes"`
	Contrasts []Fact      `json:"contrasts"`
	Clues     []Clue      `json:"clues"`
	Topics    []Topic     `json:"topics"`
}
type EpisodePack struct {
	Member
	EpisodeData Episode `json:"pack"`
}
