package dialogueeval

import (
	"context"

	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
)

type labCase struct {
	ID         string       `json:"id"`
	Mode       string       `json:"mode"`
	Anchor     string       `json:"anchor"`
	Turns      []readerTurn `json:"turns"`
	PairedWith string       `json:"paired_with,omitempty"`
}

type readerTurn struct {
	Reader string `json:"reader"`
}

type cut struct {
	Scene  roleplay.Scene `json:"scene"`
	Facts  []string       `json:"facts"`
	Source string         `json:"source"`
	Cards  []hint         `json:"cards"`
	Links  []edge         `json:"links"`
}

type hint struct {
	ID        string   `json:"id"`
	Kind      string   `json:"kind"`
	Text      string   `json:"text"`
	Knowledge string   `json:"knowledge"`
	Keywords  []string `json:"keywords"`
	Source    string   `json:"source"`
}

type edge struct {
	From     string `json:"from"`
	To       string `json:"to"`
	Relation string `json:"relation"`
	Source   string `json:"source"`
}

type trace struct {
	Selected []string `json:"selected"`
	Flat     []string `json:"flat"`
	Related  []string `json:"related"`
	State    string   `json:"state"`
}

type invoke func(ctx context.Context, system, input string) (string, error)

type session struct {
	Role    roleplay.State             `json:"role"`
	History []exploration.HistoryEntry `json:"history"`
}

type request struct {
	Mode     string  `json:"mode"`
	Anchor   string  `json:"anchor"`
	Variant  string  `json:"variant"`
	Question string  `json:"question"`
	Cut      cut     `json:"cut"`
	Prior    session `json:"prior"`
}
