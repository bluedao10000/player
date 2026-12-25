package aiprovider

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"folio.local/apps/agent/gateway"
	"folio.local/apps/agent/modelusage"
)

// Keep the credential and destination together and private. Changing the
// exported billing/cache fields of a Client cannot retarget this transport.
type remoteAgent struct {
	origin, token, revision, path string
}

func agentMode() bool { return strings.TrimSpace(os.Getenv("CONTENT_AI_MODE")) == "agent" }

func agentClient(path string) (Client, error) {
	token, revision, err := gateway.InferenceCredentials()
	if err != nil {
		return Client{}, err
	}
	origin := strings.TrimSuffix(strings.TrimSpace(os.Getenv("FOLIO_AGENT_URL")), "/")
	if !gateway.AgentOrigin(origin) {
		return Client{}, errors.New("invalid FOLIO_AGENT_URL")
	}
	return Client{
		Base: origin, Account: "agent", Model: "agent/" + revision,
		agent: &remoteAgent{origin: origin, token: token, revision: revision, path: path},
	}, nil
}

// Refuse public DNS answers at connect time, including on a later reconnect.
// Never inherit the system's outbound proxy or forward credentials on redirect.
func privateDial(_ string, address string, _ syscall.RawConn) error {
	endpoint, err := netip.ParseAddrPort(address)
	if err != nil || !gateway.PrivateAddress(endpoint.Addr()) {
		return errors.New("inference requires a private IP")
	}
	return nil
}

var agentHTTP = &http.Client{
	Transport: &http.Transport{
		DialContext:            (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second, Control: privateDial}).DialContext,
		TLSHandshakeTimeout:    5 * time.Second,
		IdleConnTimeout:        90 * time.Second,
		MaxIdleConnsPerHost:    16,
		MaxResponseHeaderBytes: 64 << 10,
		DisableCompression:     true,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// Match is the only non-streaming operation supported remotely. Only the two
// text parts cross the private boundary, never arbitrary options from Post.
func (c Client) remoteMatch(ctx context.Context, path string, input, output any, limit int64) error {
	var request struct {
		Messages []streamMessage `json:"messages"`
	}
	data, err := json.Marshal(input)
	if c.agent.path != gateway.MatchPath || path != "/chat/completions" || err != nil || json.Unmarshal(data, &request) != nil ||
		len(request.Messages) != 2 || request.Messages[0].Role != "system" || request.Messages[1].Role != "user" {
		return errors.New("invalid remote matching operation")
	}
	return c.callAgent(ctx, 45*time.Second, request.Messages[0].Content, request.Messages[1].Content, nil, func(content string) error {
		reply, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": streamMessage{Role: "assistant", Content: content}}}})
		if int64(len(reply)) > limit {
			return errors.New("provider response exceeds limit")
		}
		return json.Unmarshal(reply, output)
	})
}

func (c Client) callAgent(ctx context.Context, timeout time.Duration, instructions, input string, delta, match func(string) error) (resultErr error) {
	a := c.agent
	body, err := json.Marshal(gateway.InferenceInput{Revision: a.revision, Instructions: instructions, Input: input})
	if err != nil || len(body) > gateway.MaxInferenceBody {
		return streamError("executor_unavailable", "inference request exceeds limit")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.origin+a.path, bytes.NewReader(body))
	if err != nil {
		return streamError("executor_unavailable", "invalid inference request")
	}
	// A paid POST is never replayable, including across redirects and HTTP/2 reconnects.
	req.GetBody = nil
	req.Header.Set("Authorization", "Bearer "+a.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if ctx.Err() != nil {
		return streamContextError(ctx, ctx.Err())
	}
	event := modelusage.Event{ID: modelusage.NewID(), Purpose: c.Purpose, Subject: c.Subject, Account: c.Account, Operation: "chat/completions",
		Endpoint: a.origin, Model: "agent/" + a.revision, Started: time.Now().UTC(), Outcome: "started"}
	if err := c.dispatch(ctx, &event); err != nil {
		return err
	}
	defer c.finish(&event, &resultErr)
	res, err := agentHTTP.Do(req)
	if err != nil {
		return streamContextError(ctx, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		event.Outcome, event.Status = "http_error", res.StatusCode
		return streamHTTPError(res.StatusCode)
	}
	if kind, _, err := mime.ParseMediaType(res.Header.Get("Content-Type")); err != nil || kind != "text/event-stream" {
		return streamError("invalid_model_stream", "unexpected inference response")
	}
	return readAgentEvents(ctx, res.Body, &event, delta, match)
}

// The internal protocol uses one JSON data line and an empty separator per SSE
// event. Only a terminal receipt can complete a call. A disconnected prefix is
// never accepted or replayed, even if it looks like a complete answer.
func readAgentEvents(ctx context.Context, body io.Reader, event *modelusage.Event, delta, match func(string) error) error {
	invalid := streamError("invalid_model_stream", "invalid or incomplete inference stream")
	reader := &io.LimitedReader{R: body, N: maxWireBytes + 1}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxEventBytes)
	written := 0
	for scanner.Scan() {
		if ctx.Err() != nil {
			return streamContextError(ctx, ctx.Err())
		}
		payload, ok := bytes.CutPrefix(scanner.Bytes(), []byte("data: "))
		var frame gateway.InferenceEvent
		if !ok || !utf8.Valid(payload) || json.Unmarshal(payload, &frame) != nil || !scanner.Scan() || len(scanner.Bytes()) != 0 || reader.N <= 0 {
			break
		}
		if frame.Receipt == nil {
			written += len(frame.Delta)
			if delta == nil || frame.Delta == "" || written > maxTextBytes || frame.Content != "" || frame.Code != "" {
				return invalid
			}
			if err := delta(frame.Delta); err != nil {
				return err
			}
			continue
		}
		receipt := frame.Receipt
		if frame.Delta != "" || delta != nil && frame.Content != "" {
			return invalid
		}
		event.Status, event.Request, event.Response, event.Resolved, event.Usage = receipt.Status, receipt.Request, receipt.Response, receipt.Resolved, receipt.Usage
		switch receipt.Outcome {
		case "http_error", "provider_error", "unknown":
			event.Outcome = receipt.Outcome
			switch frame.Code {
			case "executor_unavailable", "model_busy", "upstream_timeout", "invalid_model_stream":
				return streamError(frame.Code, "inference failed")
			}
		case "ok":
			if frame.Code != "" || receipt.Status/100 != 2 {
				return invalid
			}
			if match != nil {
				if frame.Content == "" || len(frame.Content) > maxTextBytes {
					return invalid
				}
				if err := match(frame.Content); err != nil {
					return err
				}
			} else if written == 0 {
				return invalid
			}
			event.Outcome = "ok"
			return nil
		}
		return invalid
	}
	if ctx.Err() != nil {
		return streamContextError(ctx, ctx.Err())
	}
	return invalid
}
