package netroute

import (
	"net/http"
	"net/url"
	"testing"
)

func TestDomesticDirectVsOverseasProxy(t *testing.T) {
	const proxyAddr = "http://proxy.example.invalid:25238"
	t.Setenv("OVERSEAS_PROXY_URL", proxyAddr)

	directURLs := []string{
		"https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?bk_key=test",
		"https://mzh.moegirl.org.cn/%E8%8D%AF%E5%B1%8B%E5%B0%91%E5%A5%B3%E7%9A%84%E5%91%A2%E5%96%83",
		"https://api.weixin.qq.com/sns/oauth2/access_token",
		"https://openapi.alipay.com/gateway.do",
		"https://api.deepseek.com/v1/chat/completions",
		"https://ark.cn-beijing.volces.com/api/v3/responses",
		"http://127.0.0.1:4311/healthz",
		"http://api:4311/healthz",
		"http://gateway.mesh:25237/v1/chat",
	}
	for _, raw := range directURLs {
		req, err := http.NewRequest(http.MethodGet, raw, nil)
		if err != nil {
			t.Fatal(err)
		}
		got, err := ProxyFromEnv(req)
		if err != nil || got != nil {
			t.Errorf("expected direct connection for %s, got proxy=%v err=%v", raw, got, err)
		}
	}

	overseasURLs := []string{
		"https://api.bgm.tv/v0/search/subjects?limit=8",
		"https://zh.wikipedia.org/w/api.php?action=query",
		"https://en.wikipedia.org/w/api.php?action=query",
		"https://news.google.com/rss/search?q=anime",
		"https://graphql.anilist.co",
		"https://api.resend.com/emails",
		"https://appleid.apple.com/auth/keys",
		"https://api.openai.com/v1/responses",
	}
	for _, raw := range overseasURLs {
		req, err := http.NewRequest(http.MethodGet, raw, nil)
		if err != nil {
			t.Fatal(err)
		}
		got, err := ProxyFromEnv(req)
		if err != nil || got == nil || got.String() != proxyAddr {
			t.Errorf("expected overseas proxy for %s, got proxy=%v err=%v", raw, got, err)
		}
	}
}

func TestEnvOverrides(t *testing.T) {
	const proxyAddr = "http://proxy.example.invalid:25238"
	t.Setenv("OVERSEAS_PROXY_URL", proxyAddr)
	t.Setenv("DOMESTIC_DIRECT_DOMAINS", "example-cn-mirror.org")
	t.Setenv("OVERSEAS_PROXY_DOMAINS", "zh.moegirl.org.cn")

	u1, _ := url.Parse("https://sub.example-cn-mirror.org/api")
	if p, err := ProxyForURL(u1, proxyAddr); err != nil || p != nil {
		t.Fatalf("expected DOMESTIC_DIRECT_DOMAINS to bypass proxy, got %v %v", p, err)
	}
	u2, _ := url.Parse("https://zh.moegirl.org.cn/api")
	if p, err := ProxyForURL(u2, proxyAddr); err != nil || p == nil || p.String() != proxyAddr {
		t.Fatalf("expected OVERSEAS_PROXY_DOMAINS to force proxy, got %v %v", p, err)
	}
}
