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

type Lane string

const (
	ReaderCN     Lane = "reader-cn"
	ReaderGlobal Lane = "reader-global"
	Producer     Lane = "producer"
	Legacy       Lane = "legacy"
)

type Scope uint8

const (
	ReaderSceneScope Scope = iota + 1
	ProducerScope
	UsageScope
	StatusScope
)

type Operation uint8

const (
	Scene Operation = iota + 1
	Workbench
	Research
	Media
	Configuration
	Planning
	Status
	Usage
	Acknowledge
)

type UUID string

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
var keyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)

func (id UUID) Valid() bool    { return uuidPattern.MatchString(string(id)) }
func ValidKey(key string) bool { return keyPattern.MatchString(key) }
func ValidBearer(token string) bool {
	if len(token) < 32 {
		return false
	}
	for _, c := range token {
		if c < '!' || c > '~' || c == ',' {
			return false
		}
	}
	return true
}

type Phase string

const (
	Collect Phase = "collect"
	Write   Phase = "write"
)

type Args struct {
	ID       UUID
	Phase    Phase
	Revision uint64
	Attempt  uint64
}

type route struct {
	method, path string
	scope        Scope
	requestLimit int
	timeout      time.Duration
}

var routes = [...]route{
	Scene:         {"POST", "/internal/story/scene", ReaderSceneScope, 1 << 20, 480 * time.Second},
	Workbench:     {"POST", "/internal/workbench/runs", ProducerScope, 256 << 10, 260 * time.Second},
	Research:      {"POST", "/internal/research", ProducerScope, 160 << 10, 480 * time.Second},
	Media:         {"POST", "/internal/media", ProducerScope, 4 << 10, 12 * time.Second},
	Configuration: {"POST", "/internal/episode-configuration", ProducerScope, 65536, 180 * time.Second},
	Planning:      {"POST", "/internal/editor", ProducerScope, 100000, 180 * time.Second},
	Status:        {"GET", "/internal/status", StatusScope, 0, 5 * time.Second},
	Usage:         {"GET", "/internal/model-usage", UsageScope, 0, 12 * time.Second},
	Acknowledge:   {"POST", "/internal/model-usage/ack", UsageScope, 4096, 12 * time.Second},
}

func (op Operation) path(args Args) (string, bool) {
	path := routes[op].path
	switch op {
	case Workbench, Configuration, Research, Planning:
		if !args.ID.Valid() {
			return "", false
		}
		path += "/" + string(args.ID)
	}
	switch op {
	case Research:
		if args.Phase != Collect && args.Phase != Write {
			return "", false
		}
		path += "/" + string(args.Phase)
	case Planning:
		path += "/" + strconv.FormatUint(args.Revision, 10) + "/" + strconv.FormatUint(args.Attempt, 10) + "/planning"
	}
	return path, true
}

type Target struct {
	lane     Lane
	base     url.URL
	keys     [StatusScope + 1]string
	bearer   string
	secrets  []string
	redactor *strings.Replacer
}

// String and GoString deliberately omit the endpoint and credentials.
func (t Target) String() string   { return string(t.lane) }
func (t Target) GoString() string { return t.String() }
func (t Target) Lane() Lane       { return t.lane }
func (t Target) Configured() bool { return t.base.Host != "" }
func (t Target) Strict() bool     { return t.Configured() && t.lane != Legacy }
func (t Target) SameEndpoint(other Target) bool {
	return t.Configured() && t.base == other.base
}

func (t Target) MatchesEndpoint(endpoint string) bool {
	base, err := parseBase(endpoint, t.Strict())
	return err == nil && base == t.base
}

func (t Target) Redact(value string) string {
	if t.redactor == nil {
		return value
	}
	return t.redactor.Replace(value)
}

type streamRedactor struct {
	secrets []string
	pending string
}

func (t Target) StreamRedactor() *streamRedactor {
	return &streamRedactor{secrets: t.secrets}
}

// Push releases text up to the first suffix that could still match a credential.
func (r *streamRedactor) Push(text string) string {
	return r.replace(text, false)
}

func (r *streamRedactor) Flush() string {
	return r.replace("", true)
}

func (r *streamRedactor) replace(text string, final bool) string {
	if len(r.secrets) == 0 {
		return text
	}
	text = r.pending + text
	var clean strings.Builder
	start, i := 0, 0
scan:
	for i < len(text) {
		rest := text[i:]
		for _, secret := range r.secrets {
			if strings.HasPrefix(rest, secret) {
				clean.WriteString(text[start:i])
				clean.WriteString("[redacted]")
				i += len(secret)
				start = i
				continue scan
			}
			if !final && strings.HasPrefix(secret, rest) {
				break scan
			}
		}
		i++
	}
	r.pending = strings.Clone(text[i:])
	if start == 0 {
		return text[:i]
	}
	clean.WriteString(text[start:i])
	return clean.String()
}

// RedactJSON removes credentials from free text in a JSON diagnostic.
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

func NewTarget(lane Lane, endpoint, bearer string, keys map[Scope]string, secrets ...string) (Target, error) {
	var target Target
	switch lane {
	case ReaderCN, ReaderGlobal, Producer, Legacy:
	default:
		return target, ErrEndpoint
	}
	base, err := parseBase(endpoint, lane != Legacy)
	if err != nil {
		return target, err
	}
	target.lane = lane
	target.base = base
	target.bearer = bearer
	seen := make(map[string]bool)
	values := append([]string{bearer}, secrets...)
	for scope, key := range keys {
		if lane == Legacy || scope < ReaderSceneScope || scope > StatusScope || !ValidKey(key) || key == bearer || seen[key] {
			return Target{}, errors.New("invalid scoped agent credential")
		}
		seen[key] = true
		target.keys[scope] = key
		values = append(values, key)
	}
	// Replace longer credentials first if one credential is a prefix of another.
	slices.SortFunc(values, func(a, b string) int { return len(b) - len(a) })
	var replacements []string
	for _, secret := range values {
		if secret != "" {
			replacements = append(replacements, secret, "[redacted]")
			target.secrets = append(target.secrets, secret)
		}
	}
	target.redactor = strings.NewReplacer(replacements...)
	return target, nil
}

func ParseLegacyLoopback(endpoint string) (Target, error) {
	t, err := NewTarget(Legacy, endpoint, "", nil)
	if err == nil && t.base.Scheme == "http" && t.base.Path == "" {
		host := t.base.Hostname()
		if host == "localhost" || host == "127.0.0.1" || host == "::1" {
			return t, nil
		}
	}
	return Target{}, errors.New("step requires a loopback HTTP agent")
}

func parseBase(raw string, strict bool) (url.URL, error) {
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
	if strict && u.Path != "" {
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

type privateRoute struct{}

var client = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 8
	transport.Proxy = func(req *http.Request) (*url.URL, error) {
		if req.Context().Value(privateRoute{}) != nil {
			return nil, nil
		}
		return http.ProxyFromEnvironment(req)
	}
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

func WorkbenchTimeout(target Target) time.Duration {
	if target.Strict() {
		return routes[Workbench].timeout
	}
	return 240 * time.Second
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
func Do(ctx context.Context, target Target, op Operation, args Args, body []byte) (*http.Response, error) {
	if !target.Configured() {
		return nil, ErrNotConfigured
	}
	if err := CheckBody(op, body); err != nil {
		return nil, err
	}
	r := routes[op]
	path, ok := op.path(args)
	if !ok {
		return nil, errors.New("invalid agent route arguments")
	}
	key := target.keys[r.scope]
	if target.Strict() {
		if key == "" || (op == Scene && !ValidBearer(target.bearer)) ||
			(r.scope == ProducerScope && target.lane != Producer) || (op == Scene && target.lane == Producer) {
			return nil, ErrNotConfigured
		}
		ctx = context.WithValue(ctx, privateRoute{}, true)
	}
	base := target.base
	base.Path += path
	timeout := r.timeout
	if op == Workbench {
		timeout = WorkbenchTimeout(target)
	}
	run, cancel := context.WithTimeout(ctx, timeout)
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
	if key != "" {
		req.Header.Set("X-Folio-Agent-Token", key)
	}
	if op == Scene {
		req.Header.Set("Authorization", "Bearer "+target.bearer)
	}
	res, err := client.Do(req)
	if err != nil {
		cause := run.Err()
		cancel()
		if cause != nil {
			return nil, cause
		}
		return nil, fmt.Errorf("agent %s %s: connection failed", target.lane, r.path)
	}
	res.Body = responseBody{ReadCloser: res.Body, cancel: cancel, ctx: run}
	return res, nil
}

func HTTPError(target Target, op Operation, status int) error {
	if op <= 0 || int(op) >= len(routes) {
		return errors.New("invalid agent operation")
	}
	return fmt.Errorf("agent %s %s: HTTP %d", target.lane, routes[op].path, status)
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
