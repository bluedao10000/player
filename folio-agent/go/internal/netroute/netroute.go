package netroute

import (
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"sync"
)

// defaultDomesticSuffixes lists mainland China public services that should
// connect directly from Guangzhou rather than detouring through an overseas proxy.
var defaultDomesticSuffixes = []string{
	".cn",
	"baidu.com",
	"bcebos.com",
	"bdstatic.com",
	"qq.com",
	"gtimg.com",
	"wechat.com",
	"alipay.com",
	"alipaydev.com",
	"alicdn.com",
	"aliyuncs.com",
	"bilibili.com",
	"hdslb.com",
	"zhihu.com",
	"douban.com",
	"weibo.com",
	"163.com",
	"126.com",
	"sina.com",
	"sohu.com",
	"sogou.com",
	"jd.com",
	"taobao.com",
	"tmall.com",
	"dingtalk.com",
	"volces.com",
	"bytedance.com",
	"deepseek.com",
	"minimax.chat",
	"qcloud.com",
	"myqcloud.com",
}

var (
	sharedOnce sync.Once
	shared     *http.Transport
)

type splitTransport struct{}

// DefaultTransport uses split routing for the standard HTTP transport. Resolve
// custom transports at request time so clients can supply their own adapter.
func DefaultTransport() http.RoundTripper { return splitTransport{} }

func (splitTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	switch transport := http.DefaultTransport.(type) {
	case nil, *http.Transport, splitTransport:
	default:
		return transport.RoundTrip(req)
	}
	sharedOnce.Do(func() {
		shared = NewTransport()
	})
	return shared.RoundTrip(req)
}

// NewTransport clones http.DefaultTransport and attaches split domestic/overseas
// proxy routing driven by OVERSEAS_PROXY_URL.
func NewTransport() *http.Transport {
	base, ok := http.DefaultTransport.(*http.Transport)
	var t *http.Transport
	if ok {
		t = base.Clone()
	} else {
		t = &http.Transport{}
	}
	t.Proxy = ProxyFromEnv
	return t
}

// ProxyFromEnv routes domestic/internal hosts directly and overseas hosts via
// OVERSEAS_PROXY_URL (falling back to standard HTTP(S)_PROXY when unset).
func ProxyFromEnv(req *http.Request) (*url.URL, error) {
	if req == nil || req.URL == nil {
		return nil, nil
	}
	raw := strings.TrimSpace(os.Getenv("OVERSEAS_PROXY_URL"))
	if raw == "" {
		return http.ProxyFromEnvironment(req)
	}
	return ProxyForURL(req.URL, raw)
}

// ProxyForURL decides whether target should connect directly (returns nil, nil)
// or traverse overseasProxyURL.
func ProxyForURL(target *url.URL, overseasProxyURL string) (*url.URL, error) {
	if target == nil {
		return nil, nil
	}
	host := normalizeHost(target.Hostname())
	if host == "" || IsDirectHost(host) {
		return nil, nil
	}
	proxyURL, err := url.Parse(strings.TrimSpace(overseasProxyURL))
	if err != nil || proxyURL.Host == "" {
		return nil, err
	}
	return proxyURL, nil
}

// IsDirectHost reports whether host should bypass the overseas proxy:
// loopback/private/mesh addresses, single-label internal service names,
// and mainland China domestic domains (unless overridden by OVERSEAS_PROXY_DOMAINS).
func IsDirectHost(host string) bool {
	host = normalizeHost(host)
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".mesh") {
		return true
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		return isNonPublicIP(addr)
	}
	if !strings.Contains(host, ".") {
		return true
	}
	if matchesAnySuffix(host, envDomainList("OVERSEAS_PROXY_DOMAINS")) {
		return false
	}
	if matchesAnySuffix(host, defaultDomesticSuffixes) {
		return true
	}
	return matchesAnySuffix(host, envDomainList("DOMESTIC_DIRECT_DOMAINS"))
}

// IsPublicIP reports whether addr is a globally routable public IP address.
func IsPublicIP(addr netip.Addr) bool {
	return !isNonPublicIP(addr)
}

func isNonPublicIP(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() || addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() {
		return true
	}
	// Block RFC 6598 shared address space and IPv4 reserved/multicast ranges.
	if addr.Is4() {
		b := addr.As4()
		if b[0] == 100 && b[1] >= 64 && b[1] <= 127 {
			return true
		}
		if b[0] == 0 || b[0] >= 224 {
			return true
		}
	}
	return false
}

func normalizeHost(raw string) string {
	h := strings.TrimSpace(strings.ToLower(raw))
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	h = strings.TrimPrefix(strings.TrimSuffix(h, "]"), "[")
	return strings.TrimSuffix(h, ".")
}

func envDomainList(key string) []string {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(strings.ToLower(p))
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func matchesAnySuffix(host string, suffixes []string) bool {
	for _, suffix := range suffixes {
		clean := strings.TrimPrefix(suffix, ".")
		if clean == "" {
			continue
		}
		if host == clean || strings.HasSuffix(host, "."+clean) {
			return true
		}
	}
	return false
}
