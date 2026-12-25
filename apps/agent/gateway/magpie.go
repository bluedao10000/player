// Package gateway owns the model routing rules shared by Player and Knowledge.
package gateway

import (
	"errors"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// MagpieOnly disables the legacy per-task overrides for deployments where the
// upstream is reachable only through a remote Magpie service.
func MagpieOnly() bool { return env("CONTENT_AI_MODE") == "magpie-only" }

func env(name string) string { return strings.TrimSpace(os.Getenv(name)) }

type Route struct {
	Base, Model, Account string
	Key                  string `json:"-"`
}

// Magpie resolves the existing local development mode and the strict remote
// mode. The transport must still apply its endpoint and redirect checks.
func Magpie() (Route, error) {
	remote := MagpieOnly()
	base := env("MAGPIE_BASE_URL")
	if !remote && base == "" {
		base = "http://127.0.0.1:3425/v1"
	}
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return Route{}, errors.New("invalid MAGPIE_BASE_URL")
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return Route{}, errors.New("invalid MAGPIE_BASE_URL")
		}
	}
	local := u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost" || u.Hostname() == "::1" || strings.EqualFold(u.Hostname(), "host.docker.internal")
	if u.Scheme != "https" && !(u.Scheme == "http" && local && !remote) {
		return Route{}, errors.New("invalid MAGPIE_BASE_URL")
	}
	if remote {
		loopback := host == "localhost" || strings.HasSuffix(host, ".localhost") || host == "host.docker.internal" || net.ParseIP(host).IsLoopback()
		direct := host == "openai.com" || strings.HasSuffix(host, ".openai.com") || host == "chatgpt.com" || strings.HasSuffix(host, ".chatgpt.com")
		if loopback || direct {
			return Route{}, errors.New("MAGPIE_BASE_URL must be the remote HTTPS gateway")
		}
	}
	model := env("MAGPIE_CONTENT_MODEL")
	route, name, ok := strings.Cut(model, "/")
	if !ok || route == "" || name == "" || len(strings.Fields(model)) != 1 {
		return Route{}, errors.New("configure MAGPIE_CONTENT_MODEL with a complete route")
	}
	key := env("MAGPIE_API_KEY")
	if !remote && key == "" && local {
		key = "magpie"
	}
	if key == "" || strings.ContainsAny(key, "\r\n") {
		return Route{}, errors.New("configure MAGPIE_API_KEY")
	}
	account := env("MAGPIE_ACCOUNT")
	if account == "" {
		account = "magpie"
	}
	return Route{Base: strings.TrimRight(base, "/"), Model: model, Account: account, Key: key}, nil
}
