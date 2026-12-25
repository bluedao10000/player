package gateway

import (
	"encoding/json"
	"errors"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

const (
	StreamPath       = "/internal/inference/v1/stream"
	MatchPath        = "/internal/inference/v1/match"
	MaxInferenceBody = 1 << 20
)

// InferenceInput deliberately excludes provider, URL, credentials, sampling
// options and model. Revision only rejects calls against a stale cache identity.
type InferenceInput struct {
	Revision     string `json:"revision"`
	Instructions string `json:"instructions"`
	Input        string `json:"input"`
}

// Only the upstream receipt is returned. The caller owns its business subject,
// storage identity and transaction; none of those fields go to Magpie.
type Receipt struct {
	Status   int             `json:"status,omitempty"`
	Request  string          `json:"request,omitempty"`
	Response string          `json:"response,omitempty"`
	Resolved string          `json:"resolved,omitempty"`
	Usage    json.RawMessage `json:"usage,omitempty"`
	Outcome  string          `json:"outcome"`
}

type InferenceEvent struct {
	Delta   string   `json:"delta,omitempty"`
	Content string   `json:"content,omitempty"`
	Receipt *Receipt `json:"receipt,omitempty"`
	Code    string   `json:"code,omitempty"`
}

var validRevision = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,64}$`)
var validToken = regexp.MustCompile(`^[a-zA-Z0-9_-]{32,128}$`)

func InferenceCredentials() (token, revision string, err error) {
	token, revision = env("FOLIO_AGENT_TOKEN"), env("FOLIO_AGENT_REVISION")
	if !validToken.MatchString(token) || token == env("MAGPIE_API_KEY") {
		return "", "", errors.New("configure an independent FOLIO_AGENT_TOKEN")
	}
	if !validRevision.MatchString(revision) {
		return "", "", errors.New("configure FOLIO_AGENT_REVISION")
	}
	return token, revision, nil
}

func PrivateAddress(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.Zone() == "" && (ip.IsPrivate() || ip.IsLoopback() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip))
}

// DNS names require TLS. The transport also checks the actual IP at dial time.
func AgentOrigin(base string) bool {
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || strings.Contains(base, "#") || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if p := u.Port(); p != "" {
		if n, e := strconv.ParseUint(p, 10, 16); e != nil || n == 0 {
			return false
		}
	}
	ip, err := netip.ParseAddr(u.Hostname())
	switch u.Scheme {
	case "http":
		return err == nil && ip.Zone() == "" && ip.IsLoopback()
	case "https":
		return err != nil || PrivateAddress(ip)
	}
	return false
}
