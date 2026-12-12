// Run one conversation through the same turn implementation as the reader.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"time"

	"folio.local/agent/roleplay"
)

func run() error {
	var f struct {
		Locale    string
		Scene     roleplay.Scene
		Questions []string
	}
	if len(os.Args) != 2 {
		return errors.New("expected model adapter path")
	}
	if err := json.NewDecoder(os.Stdin).Decode(&f); err != nil {
		return err
	}
	switch f.Locale {
	case "":
		f.Locale = "zh-CN"
	case "zh-CN", "en", "ja", "ko":
	default:
		return fmt.Errorf("unsupported locale %q", f.Locale)
	}
	state := roleplay.State{}
	var results []map[string]string
	var runID string
	model := roleplay.ModelFunc(func(ctx context.Context, system, input string) (string, error) {
		data, err := json.Marshal(map[string]any{"system": system, "input": json.RawMessage(input)})
		if err != nil {
			return "", err
		}
		cmd := exec.CommandContext(ctx, os.Args[1])
		cmd.Stdin = bytes.NewReader(data)
		raw, err := cmd.Output()
		if err != nil {
			return "", err
		}
		var r struct{ ID, Model, Text string }
		if err = json.Unmarshal(raw, &r); err != nil {
			return "", err
		}
		if r.ID == "" || r.Model != "gpt-6.2-sol" {
			return "", errors.New("unexpected model receipt")
		}
		runID = r.ID
		return r.Text, nil
	})
	for i, q := range f.Questions {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		runID = ""
		next, err := roleplay.Turn(ctx, model, f.Scene, state, roleplay.Input{ID: fmt.Sprint(i + 1), Action: roleplay.Speak, Text: q}, f.Locale)
		cancel()
		if err != nil {
			return fmt.Errorf("turn %d: %w", i+1, err)
		}
		state = next
		reply := state.Turns[len(state.Turns)-1]
		results = append(results, map[string]string{
			"question": q, "answer": reply.Answer, "run": runID, "mode": string(reply.Mode), "locale": f.Locale,
		})
	}
	return json.NewEncoder(os.Stdout).Encode(results)
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
