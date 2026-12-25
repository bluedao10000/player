// Package aiprovider calls server-configured AI endpoints.
package aiprovider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"folio.local/apps/agent/gateway"
	"folio.local/apps/api/internal/netroute"
	"folio.local/apps/api/internal/service/modelusage"
)

type Client struct {
	Base, Model               string
	key                       string
	Purpose, Subject, Account string
	Record                    func(context.Context, modelusage.Event) error
	stream                    streamOptions
}

func Config(prefix string) (Client, error) {
	if prefix == "MATCH_AI" && gateway.MagpieOnly() {
		return magpieClient()
	}
	return validated(fromEnv(prefix), prefix)
}
func fromEnv(prefix string) Client {
	return Client{Base: strings.TrimRight(os.Getenv(prefix+"_BASE_URL"), "/"), Model: os.Getenv(prefix + "_MODEL"), Account: os.Getenv(prefix + "_ACCOUNT"), key: os.Getenv(prefix + "_API_KEY")}
}

func validated(c Client, prefix string) (Client, error) {
	if !validEndpoint(c.Base, false) || c.Model == "" {
		return Client{}, fmt.Errorf("configure %s_BASE_URL and %s_MODEL (HTTPS or local loopback)", prefix, prefix)
	}
	return c, nil
}

func validEndpoint(base string, allowPrivateHTTP bool) bool {
	return validModelEndpoint(base, allowPrivateHTTP, false)
}

func localModelHost(host string, gateway bool) bool {
	return host == "127.0.0.1" || host == "localhost" || host == "::1" || gateway && strings.EqualFold(host, "host.docker.internal")
}

func validModelEndpoint(base string, allowPrivateHTTP, gateway bool) bool {
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return false
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return false
		}
	}
	if u.Scheme == "https" {
		return true
	}
	if u.Scheme != "http" {
		return false
	}
	host := u.Hostname()
	if localModelHost(host, gateway) {
		return true
	}
	return allowPrivateHTTP && isPrivateLiteralIP(host)
}

func isPrivateLiteralIP(host string) bool {
	ip, err := netip.ParseAddr(host)
	if err != nil || ip.Zone() != "" || ip.Is4In6() || ip == netip.AddrFrom4([4]byte{169, 254, 169, 254}) {
		return false
	}
	if ip.IsPrivate() { // RFC1918 and IPv6 ULA
		return true
	}
	if !ip.Is4() {
		return false
	}
	octets := ip.As4()
	return ip.IsLinkLocalUnicast() || octets[0] == 100 && octets[1]&0xc0 == 64 // RFC6598 shared address space
}
func TypeSafe() (Client, error) {
	key := os.Getenv("TYPESAFE_API_KEY")
	if key == "" {
		return Client{}, fmt.Errorf("configure TYPESAFE_API_KEY")
	}
	model := os.Getenv("TYPESAFE_MODEL")
	if model == "" {
		model = "jev-latest"
	}
	base := strings.TrimRight(os.Getenv("TYPESAFE_BASE_URL"), "/")
	if base == "" {
		base = "https://api.typesafe.ai/v1"
	}
	return validated(Client{Base: base, Model: model, Account: os.Getenv("TYPESAFE_ACCOUNT"), key: key}, "TYPESAFE")
}
func (c Client) Post(ctx context.Context, path string, input, output any, limit int64) (resultErr error) {
	if !validEndpoint(c.Base, false) {
		return errors.New("invalid model endpoint for POST (HTTPS or local loopback required)")
	}
	body, err := json.Marshal(input)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", c.Base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.key != "" {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	client := http.Client{Transport: netroute.DefaultTransport(), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	event := modelusage.Event{ID: modelusage.NewID(), Purpose: c.Purpose, Account: c.Account, Subject: c.Subject, Operation: strings.TrimPrefix(path, "/"), Endpoint: c.Base, Model: c.Model, Started: time.Now().UTC(), Outcome: "started"}
	if c.Record != nil {
		if err = c.Record(ctx, event); err != nil {
			return fmt.Errorf("record model dispatch: %w", err)
		}
		defer func() {
			now := time.Now().UTC()
			event.Finished = &now
			finish, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if e := c.Record(finish, event); e != nil {
				resultErr = errors.Join(resultErr, fmt.Errorf("record model receipt: %w", e))
			}
		}()
	}
	event.Outcome = "unknown"
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("provider unavailable: %w", err)
	}
	defer resp.Body.Close()
	event.Status = resp.StatusCode
	event.Request = resp.Header.Get("x-request-id")
	if resp.StatusCode/100 != 2 {
		event.Outcome = "http_error"
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return err
	}
	if int64(len(data)) > limit {
		return fmt.Errorf("provider response exceeds limit")
	}
	var receipt struct {
		ID, Model string
		Usage     json.RawMessage
	}
	if json.Unmarshal(data, &receipt) == nil {
		event.Response = receipt.ID
		event.Resolved = receipt.Model
		event.Usage = receipt.Usage
		if resp.StatusCode/100 == 2 {
			event.Outcome = "ok"
		}
	}
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("provider returned HTTP %d", resp.StatusCode)
	}
	return json.Unmarshal(data, output)
}
