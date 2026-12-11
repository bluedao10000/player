// Capture the production Go companion's model input and its delivered reader output.
// With no flags this only prints the twelve model requests; it never calls a model.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"time"

	core "folio.local/agent/exploration"
)

type task struct {
	ID, Work, Edition, Chapter, Scene, Question, RequestSHA256 string
	History                                                    []core.HistoryEntry
	Cards                                                      []struct{ ID, Text string }
}

type modelRequest struct {
	ID     string          `json:"id"`
	System string          `json:"system"`
	Input  json.RawMessage `json:"input"`
}

type capture struct {
	request             modelRequest
	command, model, run string
	reader              turn
}

type turn struct {
	ID              string    `json:"id"`
	RequestSHA      string    `json:"requestSha256"`
	ModelRequestSHA string    `json:"modelRequestSha256"`
	Run             string    `json:"run"`
	Status          string    `json:"status"`
	Answer          string    `json:"answer"`
	Bindings        []binding `json:"bindings"`
	FollowUps       []string  `json:"followUps"`
	Error           string    `json:"error,omitempty"`
}
type binding struct {
	Paragraph int      `json:"paragraph"`
	CardIDs   []string `json:"cardIds"`
}

func (c *capture) Stream(ctx context.Context, system, input string, yield func(string) error) error {
	c.request.System = system
	c.request.Input = json.RawMessage(input)
	raw, err := json.Marshal(c.request)
	if err != nil {
		return err
	}
	c.reader.ModelRequestSHA = fmt.Sprintf("%x", sha256.Sum256(raw))
	if c.command == "" {
		return fmt.Errorf("request captured")
	}
	cmd := exec.CommandContext(ctx, c.command)
	cmd.Stdin = bytes.NewReader(raw)
	// A failed run remains in the denominator. Never copy credentials or model-runner logs into a receipt.
	output, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("runner failed")
	}
	var response struct{ ID, Model, Text string }
	if err := json.Unmarshal(output, &response); err != nil || response.ID == "" || response.Model != c.model {
		return fmt.Errorf("runner returned an invalid response or a different model")
	}
	c.run = response.ID
	return yield(response.Text)
}

func (c *capture) EmitPreview(string, int) {}
func (c *capture) BeginTool(string, string) (core.ToolReceipt, error) {
	return core.ToolReceipt{}, fmt.Errorf("unexpected search on a fixed-evidence task")
}
func (c *capture) EndTool(int64, []core.Card, string, string, *int) error {
	return fmt.Errorf("unexpected tool call")
}
func (c *capture) Search(context.Context, string) ([]core.Card, error) {
	return nil, fmt.Errorf("unexpected search")
}
func (c *capture) Publish(answer string, _ []core.Card, u core.CompanionUpdate) error {
	if u.Final {
		c.reader.Answer = answer
		for _, b := range u.Bindings {
			c.reader.Bindings = append(c.reader.Bindings, binding{b.Paragraph, b.CardIDs})
		}
		c.reader.FollowUps = append(c.reader.FollowUps, u.FollowUps...)
	}
	return nil
}

func execute() error {
	command := flag.String("model-command", "", "explicitly run this executable once per task, with JSON stdin and stdout")
	model := flag.String("model", "", "exact model ID returned by the executable")
	revision := flag.String("revision", "", "tested source revision or digest, including any local diff")
	flag.Parse()
	if flag.NArg() != 0 || (*command == "") != (*model == "") || (*command == "") != (*revision == "") {
		return fmt.Errorf("use no options to print requests, or supply -model-command, -model and -revision together")
	}
	var tasks []json.RawMessage
	if err := json.NewDecoder(os.Stdin).Decode(&tasks); err != nil {
		return err
	}
	if len(tasks) == 0 {
		return fmt.Errorf("empty task list")
	}
	requests := []modelRequest{}
	turns := []turn{}
	for _, raw := range tasks {
		var t task
		var fields map[string]any
		if err := json.Unmarshal(raw, &t); err != nil {
			return err
		}
		if err := json.Unmarshal(raw, &fields); err != nil {
			return err
		}
		delete(fields, "requestSha256")
		var canonical bytes.Buffer
		encoder := json.NewEncoder(&canonical)
		encoder.SetEscapeHTML(false)
		if err := encoder.Encode(fields); err != nil {
			return err
		}
		hash := fmt.Sprintf("%x", sha256.Sum256(bytes.TrimSuffix(canonical.Bytes(), []byte("\n"))))
		if t.RequestSHA256 != hash {
			return fmt.Errorf("%s: frozen input hash mismatch", t.ID)
		}
		if t.ID == "" || t.RequestSHA256 == "" || len(t.Cards) == 0 {
			return fmt.Errorf("invalid frozen task")
		}
		title := map[string]string{"tidepost": "潮汐邮局", "naruto-tv-2002": "火影忍者", "cowboy-bebop-tv": "星际牛仔"}[t.Work]
		if title == "" {
			return fmt.Errorf("missing work title for %s", t.Work)
		}
		pos := core.Position{Kind: "chapter", Chapter: t.Chapter, Scene: t.Scene, Anchor: t.Cards[len(t.Cards)-1].ID}
		if pos.Scene != "" {
			pos.Kind = "scene"
		}
		material := core.Context{Title: title, Edition: t.Edition, Position: pos, History: t.History}
		for _, p := range t.Cards {
			ref := material.AddReference("", core.Card{ID: p.ID, Kind: "evidence", Text: p.Text})
			material.Passages = append(material.Passages, ref)
		}
		c := &capture{request: modelRequest{ID: t.ID}, command: *command, model: *model,
			reader: turn{ID: t.ID, RequestSHA: t.RequestSHA256, Bindings: []binding{}, FollowUps: []string{}}}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		result, err := (core.Orchestrator{Model: c, Locale: "zh-CN"}).Execute(ctx, t.Question, false, material, c)
		cancel()
		if len(c.request.Input) == 0 {
			return fmt.Errorf("%s: did not reach answer generation: %w", t.ID, err)
		}
		requests = append(requests, c.request)
		if *command != "" {
			c.reader.Status = result.AnswerStatus
			c.reader.Run = c.run
			if err != nil {
				c.reader.Status = "failed"
				c.reader.Error = err.Error()
				if c.reader.Run == "" {
					c.reader.Run = fmt.Sprintf("failed-%s-%d", t.ID, time.Now().UnixNano())
				}
			}
			turns = append(turns, c.reader)
		}
	}
	out := json.NewEncoder(os.Stdout)
	out.SetEscapeHTML(false)
	if *command == "" {
		return out.Encode(requests)
	}
	return out.Encode(map[string]any{"kind": "go-fixed-evidence", "revision": *revision, "model": *model, "turns": turns})
}

func main() {
	if err := execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
