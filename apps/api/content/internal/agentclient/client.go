// Package agentclient implements the Go callers of the Agent's internal protocol.
package agentclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/idna"
)

type Scope uint8

const (
	ProducerScope Scope = iota + 1
	UsageScope
)

type Operation uint8

const (
	Media Operation = iota + 1
	Usage
	Acknowledge
)

type UUID string

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
var keyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)

func (id UUID) Valid() bool    { return uuidPattern.MatchString(string(id)) }
func ValidKey(key string) bool { return keyPattern.MatchString(key) }

type route struct {
	method, path string
	scope        Scope
	requestLimit int
	timeout      time.Duration
}

var routes = [...]route{
	Media:       {"POST", "/internal/media", ProducerScope, 4 << 10, 12 * time.Second},
	Usage:       {"GET", "/internal/model-usage", UsageScope, 0, 12 * time.Second},
	Acknowledge: {"POST", "/internal/model-usage/ack", UsageScope, 4096, 12 * time.Second},
}

type Target struct {
	base     url.URL
	keys     [UsageScope + 1]string
	redactor *strings.Replacer
}

// String and GoString deliberately omit the endpoint and credentials.
func (t Target) String() string   { return "media producer" }
func (t Target) GoString() string { return t.String() }
func (t Target) MatchesEndpoint(endpoint string) bool {
	base, err := parseBase(endpoint)
	return err == nil && base == t.base
}

func (t Target) Redact(value string) string {
	if t.redactor == nil {
		return value
	}
	return t.redactor.Replace(value)
}

func (t Target) RedactJSON(raw json.RawMessage) json.RawMessage {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return nil
	}
	clean, err := json.Marshal(t.redactValue(value))
	if err != nil {
		return nil
	}
	return clean
}

func (t Target) redactValue(value any) any {
	switch v := value.(type) {
	case string:
		return t.Redact(v)
	case []any:
		for i, item := range v {
			v[i] = t.redactValue(item)
		}
	case map[string]any:
		clean := make(map[string]any, len(v))
		for key, item := range v {
			clean[t.Redact(key)] = t.redactValue(item)
		}
		return clean
	}
	return value
}

var ErrEndpoint = errors.New("invalid agent endpoint")
var ErrTooLarge = errors.New("agent request exceeds size limit")
var ErrInvalidReply = errors.New("invalid agent response")
var ErrReadReply = errors.New("agent response body read failed")
var ErrNotConfigured = errors.New("agent target is unavailable")

func (t Target) Configured() bool { return t.base.Host != "" }

func NewTarget(endpoint string, keys map[Scope]string) (Target, error) {
	base, err := parseBase(endpoint)
	if err != nil {
		return Target{}, err
	}
	target := Target{base: base}
	var values []string
	for scope, key := range keys {
		if scope < ProducerScope || scope > UsageScope || !ValidKey(key) || slices.Contains(values, key) {
			return Target{}, errors.New("invalid scoped agent credential")
		}
		target.keys[scope] = key
		values = append(values, key)
	}
	// Replace longer credentials first if one credential is a prefix of another.
	slices.SortFunc(values, func(a, b string) int { return len(b) - len(a) })
	var replacements []string
	for _, secret := range values {
		if secret != "" {
			replacements = append(replacements, secret, "[redacted]")

		}
	}
	target.redactor = strings.NewReplacer(replacements...)
	return target, nil
}

func parseBase(raw string) (url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u == nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || u.Opaque != "" || u.ForceQuery || u.RawQuery != "" || strings.Contains(raw, "#") ||
		u.RawPath != "" || strings.ContainsAny(u.Path, "%\\?#") || strings.Contains(u.Path, "//") {
		return url.URL{}, ErrEndpoint
	}
	for _, c := range u.Path {
		if c < 32 || c == 127 {
			return url.URL{}, ErrEndpoint
		}
	}
	for _, segment := range strings.Split(u.Path, "/") {
		if segment == "." || segment == ".." {
			return url.URL{}, ErrEndpoint
		}
	}
	u.Path = strings.TrimSuffix(u.Path, "/")
	if u.Path != "" {
		return url.URL{}, ErrEndpoint
	}
	host := u.Hostname()
	if address, err := netip.ParseAddr(host); err == nil {
		host = address.Unmap().String()
	} else if strings.ContainsAny(host, ":[]%") {
		return url.URL{}, ErrEndpoint
	} else {
		if strings.IndexFunc(host, func(c rune) bool { return c > 127 }) >= 0 {
			host, err = idna.Lookup.ToASCII(host)
			if err != nil {
				return url.URL{}, ErrEndpoint
			}
		}
		host = strings.ToLower(host)
	}
	port := u.Port()
	if host == "" || strings.HasSuffix(host, ".") || strings.HasSuffix(u.Host, ":") {
		return url.URL{}, ErrEndpoint
	}
	if port != "" {
		number, err := strconv.ParseUint(port, 10, 16)
		if err != nil || number == 0 {
			return url.URL{}, ErrEndpoint
		}
		port = strconv.FormatUint(number, 10)
	}
	if port == "" || (port == "80" && u.Scheme == "http") || (port == "443" && u.Scheme == "https") {
		u.Host = host
		if strings.Contains(host, ":") {
			u.Host = "[" + host + "]"
		}
	} else {
		u.Host = net.JoinHostPort(host, port)
	}
	return *u, nil
}

var client = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 8
	transport.Proxy = nil
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}()

type responseBody struct {
	io.ReadCloser
	cancel context.CancelFunc
	ctx    context.Context
}

func (b responseBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err != nil && err != io.EOF {
		if b.ctx.Err() != nil {
			return n, b.ctx.Err()
		}
		return n, ErrReadReply
	}
	return n, err
}

func (b responseBody) Close() error {
	defer b.cancel()
	if b.ReadCloser.Close() != nil {
		return ErrReadReply
	}
	return nil
}

func CheckBody(op Operation, body []byte) error {
	if op <= 0 || int(op) >= len(routes) {
		return errors.New("invalid agent operation")
	}
	if len(body) > routes[op].requestLimit {
		return ErrTooLarge
	}
	return nil
}

// Do creates a new request. The caller owns the response body on all statuses.
func Do(ctx context.Context, target Target, op Operation, body []byte) (*http.Response, error) {
	if !target.Configured() {
		return nil, ErrNotConfigured
	}
	if err := CheckBody(op, body); err != nil {
		return nil, err
	}
	r := routes[op]
	key := target.keys[r.scope]
	if key == "" {
		return nil, ErrNotConfigured
	}
	base := target.base
	base.Path = r.path
	run, cancel := context.WithTimeout(ctx, r.timeout)
	var payload io.Reader
	if r.method == http.MethodPost {
		payload = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(run, r.method, base.String(), payload)
	if err != nil {
		cancel()
		return nil, ErrEndpoint
	}
	if r.method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
		// Prevent replay on transport failures, including requests with an empty body.
		req.GetBody = nil
		if req.Body == http.NoBody {
			req.Body = io.NopCloser(bytes.NewReader(nil))
		}
	}
	req.Header.Set("X-Folio-Agent-Token", key)
	res, err := client.Do(req)
	if err != nil {
		cause := run.Err()
		cancel()
		if cause != nil {
			return nil, cause
		}
		return nil, fmt.Errorf("agent %s: connection failed", r.path)
	}
	res.Body = responseBody{ReadCloser: res.Body, cancel: cancel, ctx: run}
	return res, nil
}

func HTTPError(op Operation, status int) error {
	if op <= 0 || int(op) >= len(routes) {
		return errors.New("invalid agent operation")
	}
	return fmt.Errorf("agent %s: HTTP %d", routes[op].path, status)
}

// ReadJSON distinguishes transport failures from malformed or oversized replies.
func ReadJSON(body io.Reader, limit int64, out any) error {
	raw, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return err
		}
		return ErrReadReply
	}
	if int64(len(raw)) > limit || !utf8.Valid(raw) || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, out) != nil {
		return ErrInvalidReply
	}
	return nil
}
