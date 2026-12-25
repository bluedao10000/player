package inference

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	_ "image/jpeg"
	"io"
	"strings"
)

type piTool struct {
	Type        string         `json:"type"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters"`
	Strict      *bool          `json:"strict,omitempty"`
}

type piRequest struct {
	Model        string           `json:"model"`
	Input        []map[string]any `json:"input"`
	Instructions string           `json:"instructions,omitempty"`
	Stream       bool             `json:"stream"`
	Store        bool             `json:"store"`
	Tools        []piTool         `json:"tools,omitempty"`
	ToolChoice   string           `json:"tool_choice,omitempty"`
	Reasoning    *struct {
		Effort  string `json:"effort"`
		Summary string `json:"summary,omitempty"`
	} `json:"reasoning,omitempty"`
	Include     []string `json:"include,omitempty"`
	CacheKey    string   `json:"prompt_cache_key,omitempty"`
	MaxTokens   int      `json:"max_output_tokens,omitempty"`
	Temperature *float64 `json:"temperature,omitempty"`
}

func opsToolName(name string) bool {
	switch name {
	case "folio_get_episode_hooks", "generate_creative_meme", "edit_creative_meme", "render_slide2_chat", "manage_packs":
		return true
	}
	return false
}

func onlyFields(obj map[string]any, fields string) bool {
	for key := range obj {
		if strings.ContainsRune(key, ' ') || !strings.Contains(" "+fields+" ", " "+key+" ") {
			return false
		}
	}
	return true
}

func piContent(value any) bool {
	if _, ok := value.(string); ok {
		return true
	}
	items, ok := value.([]any)
	if !ok || len(items) == 0 || len(items) > 32 {
		return false
	}
	for _, item := range items {
		part, _ := item.(map[string]any)
		switch part["type"] {
		case "input_text", "output_text":
			if _, ok := part["text"].(string); !ok || !onlyFields(part, "type text annotations") {
				return false
			}
			if anns, ok := part["annotations"]; ok {
				if list, ok := anns.([]any); !ok || len(list) != 0 {
					return false
				}
			}
		case "input_image":
			if !onlyFields(part, "type image_url detail") {
				return false
			}
			url, _ := part["image_url"].(string)
			data, ok := strings.CutPrefix(url, "data:image/jpeg;base64,")
			if !ok {
				return false
			}
			raw, err := base64.StdEncoding.DecodeString(data)
			if err != nil {
				return false
			}
			cfg, kind, err := image.DecodeConfig(bytes.NewReader(raw))
			if err != nil || kind != "jpeg" || !validPixels(cfg) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// Only the transcript shapes emitted by Pi are replayable. In particular,
// never pass through hosted tools, remote files, image URLs or MCP servers.
func piItem(item map[string]any) bool {
	switch item["type"] {
	case nil, "message":
		if !onlyFields(item, "type id role content status phase") {
			return false
		}
		switch item["role"] {
		case "user", "developer", "system", "assistant":
			return piContent(item["content"])
		}
	case "function_call":
		name, _ := item["name"].(string)
		return onlyFields(item, "type id name call_id status arguments") && opsToolName(name)
	case "function_call_output":
		return onlyFields(item, "type call_id output") && piContent(item["output"])
	case "reasoning":
		return onlyFields(item, "type id summary encrypted_content status content")
	}
	return false
}

func opsTextRequest(body io.Reader, model string) ([]byte, error) {
	var p piRequest
	if decodeOpsJSON(body, &p) != nil || p.Model != opsText || !p.Stream || p.Store || len(p.Input) == 0 || len(p.Input) > 512 || len(p.Tools) > 5 || p.MaxTokens < 0 {
		return nil, errBadOpsInput
	}
	if p.ToolChoice != "" && p.ToolChoice != "auto" && p.ToolChoice != "required" && p.ToolChoice != "none" {
		return nil, errBadOpsInput
	}
	if len(p.Include) > 0 && (len(p.Include) != 1 || p.Include[0] != "reasoning.encrypted_content") {
		return nil, errBadOpsInput
	}
	for _, item := range p.Input {
		if !piItem(item) {
			return nil, errBadOpsInput
		}
	}
	for _, tool := range p.Tools {
		if tool.Type != "function" || !opsToolName(tool.Name) {
			return nil, errBadOpsInput
		}
	}
	p.Model = model
	if p.MaxTokens == 0 || p.MaxTokens > 8192 {
		p.MaxTokens = 8192
	}
	return json.Marshal(p)
}
