package aiprovider

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"folio.local/apps/agent/gateway"
	"folio.local/apps/agent/modelusage"
)

const (
	maxEventBytes = 1 << 20
	maxWireBytes  = 16 << 20
	maxTextBytes  = 64 << 10
)

var ErrStreamNotConfigured = errors.New("streaming model provider is not configured")

// StreamError carries a code safe to expose without relaying upstream content.
type StreamError struct {
	Code string
	err  error
}

func (e *StreamError) Error() string { return e.Code + ": " + e.err.Error() }
func (e *StreamError) Unwrap() error { return e.err }

func streamError(code, message string) error {
	return &StreamError{Code: code, err: errors.New(message)}
}

type streamOptions struct {
	protocol       string
	effort         string
	temperature    *float64
	enableThinking *bool
	streamTimeout  time.Duration
	allowPrivate   bool
	gateway        bool
}

// StreamConfig opts into a dedicated direct transport and its private HTTP policy.
// Existing Post callers continue to use Config and their current transport.
func StreamConfig(prefix string) (Client, error) {
	if agentMode() {
		switch prefix {
		case "EDITOR_ROLEPLAY_MODEL", "EXPLORATION_MODEL":
			return agentClient(gateway.StreamPath)
		default:
			return Client{}, ErrStreamNotConfigured
		}
	}
	if prefix == "EDITOR_ROLEPLAY_MODEL" && gateway.MagpieOnly() {
		return magpieClient()
	}
	c := fromEnv(prefix)
	c.Base = strings.TrimRight(strings.TrimSpace(c.Base), "/")
	c.Model = strings.TrimSpace(c.Model)
	if c.Base == "" && c.Model == "" {
		return Client{}, ErrStreamNotConfigured
	}
	if c.Base == "" || c.Model == "" {
		return Client{}, streamError("executor_unavailable", "configure both "+prefix+"_BASE_URL and "+prefix+"_MODEL")
	}
	opts := &c.stream
	opts.allowPrivate = os.Getenv(prefix+"_ALLOW_PRIVATE_HTTP") == "1"
	if !validEndpoint(c.Base, opts.allowPrivate) {
		return Client{}, streamError("executor_unavailable", "invalid "+prefix+"_BASE_URL")
	}
	opts.protocol = strings.TrimSpace(os.Getenv(prefix + "_API"))
	if opts.protocol == "" {
		opts.protocol = strings.TrimSpace(os.Getenv(prefix + "_PROTOCOL"))
	}
	switch opts.protocol {
	case "":
		opts.protocol = "responses"
	case "chat-completions":
		opts.protocol = "chat_completions"
	case "responses", "chat_completions":
	default:
		return Client{}, streamError("executor_unavailable", "invalid "+prefix+"_API")
	}
	if opts.protocol == "responses" {
		raw, set := os.LookupEnv(prefix + "_REASONING_EFFORT")
		if !set {
			raw = "low"
		}
		switch effort := strings.TrimSpace(raw); effort {
		case "", "default":
		case "none", "minimal", "low", "medium", "high":
			opts.effort = effort
		default:
			return Client{}, streamError("executor_unavailable", "invalid "+prefix+"_REASONING_EFFORT")
		}
	}
	if raw := strings.TrimSpace(os.Getenv(prefix + "_TEMPERATURE")); raw != "" {
		temp, err := strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(temp) || temp < 0 || temp > 2 {
			return Client{}, streamError("executor_unavailable", "invalid "+prefix+"_TEMPERATURE")
		}
		opts.temperature = &temp
	}
	return c, nil
}

var streamHTTP = &http.Client{
	Transport: &http.Transport{
		DialContext:            (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:      true,
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  15 * time.Second,
		IdleConnTimeout:        90 * time.Second,
		MaxIdleConns:           16,
		MaxIdleConnsPerHost:    16,
		MaxResponseHeaderBytes: 64 << 10,
	},
	Timeout:       45 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type streamMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type streamPayload struct {
	Model          string            `json:"model"`
	Stream         bool              `json:"stream"`
	Temperature    *float64          `json:"temperature,omitempty"`
	EnableThinking *bool             `json:"enable_thinking,omitempty"`
	Reasoning      map[string]string `json:"reasoning,omitempty"`
	StreamOptions  map[string]bool   `json:"stream_options,omitempty"`
	Input          []streamMessage   `json:"input,omitempty"`
	Messages       []streamMessage   `json:"messages,omitempty"`
}

// Stream sends one text request and calls delta in wire order. A callback may
// reject output or stop the stream by returning an error.
func (c Client) Stream(ctx context.Context, instructions, input string, delta func(string) error) error {
	return c.streamWithTimeout(ctx, streamHTTP, instructions, input, delta)
}

func (c Client) streamWithTimeout(ctx context.Context, base *http.Client, instructions, input string, delta func(string) error) error {
	if c.stream.streamTimeout <= 0 {
		return c.streamWithClient(ctx, base, instructions, input, delta)
	}
	client := *base
	client.Timeout = 0
	callCtx, cancel := context.WithTimeout(ctx, c.stream.streamTimeout)
	defer cancel()
	return c.streamWithClient(callCtx, &client, instructions, input, delta)
}

// StreamOffline uses a longer response budget for structured production.
func (c Client) StreamOffline(ctx context.Context, instructions, input string, delta func(string) error) error {
	c.stream.enableThinking = nil
	c.stream.streamTimeout = 0
	return c.streamWithClient(ctx, offlineStreamHTTP, instructions, input, delta)
}

var offlineStreamHTTP = func() *http.Client {
	client := *streamHTTP
	transport := streamHTTP.Transport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 45 * time.Second
	client.Transport = transport
	client.Timeout = 4 * time.Minute
	return &client
}()

func (c Client) streamWithClient(ctx context.Context, client *http.Client, instructions, input string, delta func(string) error) (resultErr error) {
	if c.agent != nil {
		if c.agent.path != gateway.StreamPath || delta == nil {
			return streamError("executor_unavailable", "invalid inference operation")
		}
		return c.callAgent(ctx, client.Timeout, instructions, input, delta, nil)
	}
	opts := c.stream
	if opts.protocol == "" || !validModelEndpoint(c.Base, opts.allowPrivate, opts.gateway) || strings.TrimSpace(c.Model) == "" || delta == nil {
		return streamError("executor_unavailable", "invalid streaming client")
	}
	messages := []streamMessage{{Role: "system", Content: instructions}, {Role: "user", Content: input}}
	payload := streamPayload{Model: c.Model, Stream: true, Temperature: opts.temperature}
	path := "/responses"
	if opts.protocol == "chat_completions" {
		path = "/chat/completions"
		payload.Messages = messages
		payload.StreamOptions = map[string]bool{"include_usage": true}
		if opts.enableThinking != nil {
			payload.EnableThinking = opts.enableThinking
		}
	} else {
		payload.Input = messages
		if opts.effort != "" {
			payload.Reasoning = map[string]string{"effort": opts.effort}
		}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Base+path, bytes.NewReader(body))
	if err != nil {
		return streamError("executor_unavailable", "invalid streaming request")
	}
	// A paid POST is never replayable, including across redirects and HTTP/2 reconnects.
	req.GetBody = nil
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if c.key != "" {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	event := modelusage.Event{
		ID: modelusage.NewID(), Purpose: c.Purpose, Subject: c.Subject, Account: c.Account, Operation: strings.TrimPrefix(path, "/"),
		Endpoint: c.Base, Model: c.Model, Started: time.Now().UTC(), Outcome: "started",
	}
	if opts.effort != "" || opts.temperature != nil {
		event.TextParameters = &modelusage.TextParameters{ReasoningEffort: opts.effort, Temperature: opts.temperature}
	}
	if ctx.Err() != nil {
		return streamContextError(ctx, ctx.Err())
	}
	if err := c.dispatch(ctx, &event); err != nil {
		return err
	}
	defer c.finish(&event, &resultErr)
	resp, err := client.Do(req)
	if err != nil {
		return streamContextError(ctx, err)
	}
	defer resp.Body.Close()
	event.Status = resp.StatusCode
	event.Request = resp.Header.Get("x-request-id")
	if resp.StatusCode/100 != 2 {
		event.Outcome = "http_error"
		return streamHTTPError(resp.StatusCode)
	}
	mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || mediaType != "text/event-stream" {
		return streamError("invalid_model_stream", "provider did not return an event stream")
	}
	err = readModelStream(ctx, resp.Body, opts.protocol == "responses", &event, delta)
	if ctx.Err() != nil {
		event.Outcome = "unknown"
		return streamContextError(ctx, ctx.Err())
	}
	if err == nil {
		event.Outcome = "ok"
	}
	return err
}

func streamContextError(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.Canceled) {
		return ctx.Err()
	}
	var timeout net.Error
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout() {
		return streamError("upstream_timeout", "model request timed out")
	}
	return streamError("model_busy", "model connection unavailable")
}

func streamHTTPError(status int) error {
	switch {
	case status == http.StatusRequestTimeout || status == http.StatusGatewayTimeout:
		return streamError("upstream_timeout", "model gateway timed out")
	case status == http.StatusTooManyRequests || status >= 500:
		return streamError("model_busy", fmt.Sprintf("model gateway returned HTTP %d", status))
	default:
		return streamError("executor_unavailable", fmt.Sprintf("model endpoint returned HTTP %d", status))
	}
}

type streamReceipt struct {
	ID, Model string
	Usage     json.RawMessage
}

func (r streamReceipt) record(event *modelusage.Event) {
	if r.ID != "" {
		event.Response = r.ID
	}
	if r.Model != "" {
		event.Resolved = r.Model
	}
	if usage := bytes.TrimSpace(r.Usage); len(usage) > 0 && !bytes.Equal(usage, []byte("null")) {
		event.Usage = r.Usage
	}
}

type streamFrame struct {
	streamReceipt
	Type     string
	Delta    string
	Code     string
	Response *struct {
		streamReceipt
		Status string
		Error  *struct{ Code string }
		Output []struct {
			Type, Role, Status string
			Content            []struct{ Type, Text string }
		}
	}
	Error   *struct{ Code string }
	Choices []struct {
		Index        int
		Delta        struct{ Content string }
		FinishReason string `json:"finish_reason"`
	}
}

func readModelStream(ctx context.Context, body io.Reader, responses bool, receipt *modelusage.Event, delta func(string) error) error {
	reader := &io.LimitedReader{R: body, N: maxWireBytes + 1}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxEventBytes)
	var data bytes.Buffer
	var streamed strings.Builder
	var eventName string
	written := 0
	firstLine, nonempty, finished := true, false, false
	emit := func(s string) error {
		written += len(s)
		if written > maxTextBytes || !utf8.ValidString(s) {
			return streamError("invalid_model_stream", "model output exceeds limits")
		}
		nonempty = nonempty || strings.TrimSpace(s) != ""
		if s == "" {
			return nil
		}
		return delta(s)
	}
	for scanner.Scan() {
		if ctx.Err() != nil {
			return streamContextError(ctx, ctx.Err())
		}
		line := scanner.Bytes()
		if firstLine {
			line = bytes.TrimPrefix(line, []byte("\xef\xbb\xbf"))
			firstLine = false
		}
		if len(line) != 0 {
			field, value, _ := bytes.Cut(line, []byte(":"))
			value = bytes.TrimPrefix(value, []byte(" "))
			switch string(field) {
			case "event":
				eventName = string(value)
			case "data":
				if data.Len()+len(value)+1 > maxEventBytes {
					return streamError("invalid_model_stream", "model event exceeds limits")
				}
				data.Write(value)
				data.WriteByte('\n')
			}
			continue
		}
		name := eventName
		eventName = ""
		if data.Len() == 0 {
			continue
		}
		payload := bytes.TrimSpace(data.Bytes())
		if reader.N <= 0 {
			return streamError("invalid_model_stream", "model stream exceeds limits")
		}
		if bytes.Equal(payload, []byte("[DONE]")) {
			if !responses && nonempty && finished {
				return nil
			}
			break
		}
		var f streamFrame
		if len(payload) == 0 || payload[0] != '{' || !utf8.Valid(payload) || json.Unmarshal(payload, &f) != nil {
			return streamError("invalid_model_stream", "malformed model event")
		}
		data.Reset()
		f.streamReceipt.record(receipt)
		if f.Response != nil {
			f.Response.streamReceipt.record(receipt)
		}
		if f.Error != nil || f.Response != nil && f.Response.Error != nil || f.Type == "error" || name == "error" ||
			f.Type == "response.failed" || name == "response.failed" {
			receipt.Outcome = "provider_error"
			code := f.Code
			if f.Error != nil {
				code = f.Error.Code
			}
			if f.Response != nil && f.Response.Error != nil {
				code = f.Response.Error.Code
			}
			switch code {
			case "rate_limit_exceeded", "insufficient_quota", "server_error", "overloaded":
				return streamError("model_busy", "model reported an upstream failure")
			case "timeout":
				return streamError("upstream_timeout", "model reported a timeout")
			default:
				return streamError("invalid_model_stream", "model reported a failed stream")
			}
		}
		if responses {
			if f.Type != "" && name != "" && name != "message" && f.Type != name {
				return streamError("invalid_model_stream", "inconsistent model event type")
			}
			kind := f.Type
			if kind == "" {
				kind = name
			}
			switch kind {
			case "response.output_text.delta":
				if err := emit(f.Delta); err != nil {
					return err
				}
				streamed.WriteString(f.Delta)
			case "response.completed":
				if f.Response == nil || f.Response.Status != "" && f.Response.Status != "completed" {
					return streamError("invalid_model_stream", "model did not complete a text response")
				}
				if f.Response.Output != nil {
					// The terminal snapshot can carry text omitted by a compatible
					// gateway's delta stream. Never replace an already published prefix.
					var final strings.Builder
					for _, item := range f.Response.Output {
						if item.Type != "message" || item.Role != "assistant" {
							continue
						}
						if item.Status != "" && item.Status != "completed" {
							return streamError("invalid_model_stream", "assistant message was incomplete")
						}
						for _, part := range item.Content {
							if part.Type == "output_text" {
								final.WriteString(part.Text)
							}
						}
					}
					suffix, ok := strings.CutPrefix(final.String(), streamed.String())
					if !ok {
						return streamError("invalid_model_stream", "completed text differs from delivered text")
					}
					if err := emit(suffix); err != nil {
						return err
					}
				}
				if nonempty {
					return nil
				}
				return streamError("invalid_model_stream", "model did not complete a text response")
			case "response.incomplete":
				return streamError("invalid_model_stream", "model response was incomplete")
			}
			continue
		}
		for _, choice := range f.Choices {
			if choice.Index != 0 {
				continue
			}
			switch choice.FinishReason {
			case "":
			case "stop":
				finished = true
			default:
				return streamError("invalid_model_stream", "model did not finish the text response")
			}
			if err := emit(choice.Delta.Content); err != nil {
				return err
			}
		}
	}
	if ctx.Err() != nil || scanner.Err() != nil {
		err := streamContextError(ctx, scanner.Err())
		var classified *StreamError
		if ctx.Err() != nil || errors.As(err, &classified) && classified.Code == "upstream_timeout" {
			return err
		}
	}
	return streamError("invalid_model_stream", "model stream ended without a complete text response")
}

func (e *StreamError) ModelErrorCode() string { return e.Code }
