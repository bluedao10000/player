package aiprovider

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	defaultQianwenStreamTimeout = 75 * time.Second
	minContentAIStreamTimeout   = 5
	maxContentAIStreamTimeout   = 120
)

func CompanionConfig() (Client, error) {
	env := func(name string) string { return strings.TrimSpace(os.Getenv(name)) }
	for _, field := range []string{"BASE_URL", "MODEL", "API", "PROTOCOL", "API_KEY", "ACCOUNT", "ALLOW_PRIVATE_HTTP", "REASONING_EFFORT", "TEMPERATURE"} {
		if v := env("EXPLORATION_MODEL_" + field); v != "" && !(field == "ALLOW_PRIVATE_HTTP" && v == "0") {
			c, err := StreamConfig("EXPLORATION_MODEL")
			if err == ErrStreamNotConfigured {
				return Client{}, fmt.Errorf("configure EXPLORATION_MODEL_BASE_URL and EXPLORATION_MODEL_MODEL")
			}
			if c.stream.protocol == "responses" && env("EXPLORATION_MODEL_REASONING_EFFORT") == "" {
				c.stream.effort = "low"
			}
			return c, err
		}
	}
	mode := env("CONTENT_AI_MODE")
	if mode == "magpie" {
		base := first(env("MAGPIE_BASE_URL"), "http://127.0.0.1:3425/v1")
		if !validModelEndpoint(base, false, true) {
			return Client{}, fmt.Errorf("invalid MAGPIE_BASE_URL")
		}
		model := env("MAGPIE_CONTENT_MODEL")
		route, name, ok := strings.Cut(model, "/")
		if !ok || route == "" || name == "" || len(strings.Fields(model)) != 1 {
			return Client{}, fmt.Errorf("configure MAGPIE_CONTENT_MODEL with a complete route")
		}
		key := env("MAGPIE_API_KEY")
		u, _ := url.Parse(base)
		if key == "" && localModelHost(u.Hostname(), true) {
			key = "magpie"
		}
		if key == "" {
			return Client{}, fmt.Errorf("configure MAGPIE_API_KEY")
		}
		return Client{Base: strings.TrimRight(base, "/"), Model: model, Account: first(env("MAGPIE_ACCOUNT"), "magpie"), key: key, stream: streamOptions{protocol: "chat_completions", gateway: true}}, nil
	}
	if mode != "" && mode != "direct" {
		return Client{}, fmt.Errorf("invalid CONTENT_AI_MODE")
	}
	const deepseek = "https://api.deepseek.com"
	const openai = "https://api.openai.com"
	const qianwenTokenPlan = "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1"
	base, provider := env("CONTENT_AI_BASE_URL"), env("CONTENT_AI_PROVIDER")
	contentKey, deepseekKey := env("CONTENT_AI_API_KEY"), env("DEEPSEEK_API_KEY")
	qianwenKey := first(env("QIANWEN_TOKEN_PLAN_API_KEY"), env("QIANWEN_API_KEY"))
	researchKey := first(env("RESEARCH_OPENAI_API_KEY"), env("OPENAI_API_KEY"))
	model, protocol := env("CONTENT_AI_MODEL"), env("CONTENT_AI_PROTOCOL")
	origin := ""
	if base != "" {
		if !validEndpoint(base, false) {
			return Client{}, fmt.Errorf("invalid CONTENT_AI_BASE_URL")
		}
		u, _ := url.Parse(base)
		origin = u.Scheme + "://" + strings.ToLower(u.Host)
		origin = strings.TrimSuffix(origin, ":443")
	}
	if provider == "" {
		switch {
		case origin == "https://token-plan.maas.qianwenaiapi.com":
			provider = "qianwen-token-plan"
		case qianwenKey != "":
			provider = "qianwen-token-plan"
		case origin == deepseek && !(contentKey != "" && deepseekKey == ""):
			provider = "deepseek"
		case origin == openai:
			provider = "openai"
		case origin != "":
			provider = "openai-compatible"
		case contentKey != "" || protocol == "responses" || model != "" && !strings.HasPrefix(model, "deepseek-"):
			provider = "openai"
		case deepseekKey != "" || strings.HasPrefix(model, "deepseek-"):
			provider = "deepseek"
		case researchKey != "" || env("RESEARCH_MODEL") != "":
			provider = "openai"
		default:
			provider = "deepseek"
		}
	}
	key, account := contentKey, first(env("CONTENT_AI_ACCOUNT"), "default")
	keyField := "CONTENT_AI_API_KEY"
	switch provider {
	case "qianwen", "qwen", "qianwen-token-plan":
		base, model, protocol = first(base, qianwenTokenPlan), first(model, "qwen3.8-flash"), first(protocol, "chat-completions")
		key, keyField, account = first(qianwenKey, contentKey), "QIANWEN_TOKEN_PLAN_API_KEY", first(env("CONTENT_AI_ACCOUNT"), "qianwen-token-plan")
	case "deepseek":
		if origin != "" && origin != deepseek {
			return Client{}, fmt.Errorf("CONTENT_AI_BASE_URL conflicts with CONTENT_AI_PROVIDER")
		}
		base, model, protocol = first(base, deepseek), first(model, "deepseek-flash"), first(protocol, "chat-completions")
		key, keyField, account = deepseekKey, "DEEPSEEK_API_KEY", first(env("CONTENT_AI_ACCOUNT"), "deepseek")
	case "openai":
		if origin != "" && origin != openai {
			return Client{}, fmt.Errorf("CONTENT_AI_BASE_URL conflicts with CONTENT_AI_PROVIDER")
		}
		base, key = first(base, openai+"/v1"), first(key, researchKey)
	case "openai-compatible":
		if base == "" {
			return Client{}, fmt.Errorf("configure CONTENT_AI_BASE_URL")
		}
		if env("CONTENT_AI_PROVIDER") == "openai-compatible" {
			protocol = first(protocol, "chat-completions")
		}
	default:
		return Client{}, fmt.Errorf("invalid CONTENT_AI_PROVIDER")
	}
	model = first(model, env("RESEARCH_MODEL"), "gpt-4.1-mini")
	protocol = first(protocol, "responses")
	if protocol != "chat-completions" && protocol != "responses" || provider == "deepseek" && protocol != "chat-completions" {
		return Client{}, fmt.Errorf("invalid CONTENT_AI_PROTOCOL")
	}
	if key == "" {
		if mode == "" && env("CONTENT_AI_PROVIDER") == "" && env("CONTENT_AI_MODEL") == "" && origin == "" && env("RESEARCH_MODEL") == "" && env("CONTENT_AI_PROTOCOL") == "" {
			return Client{}, ErrStreamNotConfigured
		}
		return Client{}, fmt.Errorf("configure %s", keyField)
	}
	opts := streamOptions{protocol: strings.ReplaceAll(protocol, "-", "_")}
	if isQianwenProvider(provider) && protocol == "chat-completions" {
		enableThinking, err := qianwenEnableThinking(env("CONTENT_AI_ENABLE_THINKING"), model)
		if err != nil {
			return Client{}, err
		}
		streamTimeout, err := qianwenStreamTimeout(env("CONTENT_AI_STREAM_TIMEOUT_SECONDS"))
		if err != nil {
			return Client{}, err
		}
		opts.enableThinking = enableThinking
		opts.streamTimeout = streamTimeout
	}
	return Client{Base: strings.TrimRight(base, "/"), Model: model, Account: account, key: key, stream: opts}, nil
}

func isQianwenProvider(provider string) bool {
	switch provider {
	case "qianwen", "qwen", "qianwen-token-plan":
		return true
	default:
		return false
	}
}

func qianwenEnableThinking(raw, model string) (*bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		if strings.EqualFold(strings.TrimSpace(model), "qwen3.8-flash") {
			v := false
			return &v, nil
		}
		return nil, nil
	case "false":
		v := false
		return &v, nil
	case "true":
		v := true
		return &v, nil
	case "auto":
		return nil, nil
	default:
		return nil, fmt.Errorf("invalid CONTENT_AI_ENABLE_THINKING")
	}
}

func qianwenStreamTimeout(raw string) (time.Duration, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return defaultQianwenStreamTimeout, nil
	}
	sec, err := strconv.Atoi(raw)
	if err != nil || sec < minContentAIStreamTimeout || sec > maxContentAIStreamTimeout {
		return 0, fmt.Errorf("invalid CONTENT_AI_STREAM_TIMEOUT_SECONDS")
	}
	return time.Duration(sec) * time.Second, nil
}

func first(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// CompanionIdentity includes generation parameters in offline cache keys.
func (c Client) CompanionIdentity() string {
	temperature := ""
	if c.stream.temperature != nil {
		temperature = fmt.Sprint(*c.stream.temperature)
	}
	return strings.Join([]string{c.Base, c.Model, c.Account, c.stream.protocol, c.stream.effort, temperature}, " ")
}
