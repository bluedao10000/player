// Build this same driver against each revision's Go module.
package main

import (
	"context"
	"encoding/json"
	"folio.local/apps/agent/roleplay"
	"os"
)

type probe struct {
	Scene    roleplay.Scene
	History  [][2]string
	Accepted []roleplay.Exchange
	Reader   string
	Raw      string
}

func main() {
	var p probe
	if err := json.NewDecoder(os.Stdin).Decode(&p); err != nil {
		panic(err)
	}
	state := roleplay.State{Mode: roleplay.Acting}
	for _, pair := range p.History {
		state.Turns = append(state.Turns, roleplay.Exchange{Input: roleplay.Input{Action: roleplay.Speak, Text: pair[0]}, Mode: roleplay.Acting, Answer: pair[1], Locale: "zh-CN"})
	}
	state.Turns = append(state.Turns, p.Accepted...)
	var system, input string
	model := roleplay.ModelFunc(func(_ context.Context, s, u string) (string, error) {
		if system != "" {
			panic("unexpected second call")
		}
		system, input = s, u
		if p.Raw == "" {
			return "capture", nil
		}
		return p.Raw, nil
	})
	next, err := roleplay.Turn(context.Background(), model, p.Scene, state, roleplay.Input{Action: roleplay.Speak, Text: p.Reader}, "zh-CN")
	if err != nil || system == "" {
		panic("unaccepted reply or invalid probe")
	}
	out := json.NewEncoder(os.Stdout)
	if p.Raw != "" {
		err = out.Encode(next.Turns[len(state.Turns)])
	} else {
		err = out.Encode(map[string]any{"system": system, "input": json.RawMessage(input)})
	}
	if err != nil {
		panic(err)
	}
}
