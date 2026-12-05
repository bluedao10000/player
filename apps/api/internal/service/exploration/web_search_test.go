package exploration

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type searchTransport func(*http.Request) (*http.Response, error)

func (f searchTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func searchResponse(status int, body string) (*http.Response, error) {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestSearchWebEditionAndSourceCards(t *testing.T) {
	now := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	client := &http.Client{Transport: searchTransport(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Host {
		case "api.bgm.tv":
			return searchResponse(200, `{"data":[{"id":253,"type":2,"name_cn":"星际牛仔","date":"1998-10-23","images":{"common":"https://lain.bgm.tv/pic/cover.jpg"},"infobox":[{"key":"导演","value":"渡辺信一郎"}]},{"id":254,"type":2,"name_cn":"星际牛仔","date":"2001-03-05","infobox":[{"key":"导演","value":"另一个版本"}]}]}`)
		case "zh.wikipedia.org":
			return searchResponse(200, `{"query":{"pages":[{"title":"星际牛仔","extract":"公开资料摘要","fullurl":"https://zh.wikipedia.org/wiki/星际牛仔","thumbnail":{"source":"https://localhost/private"}},{"title":"无关页面","extract":"没有作品名称","fullurl":"https://zh.wikipedia.org/wiki/其他"}]}} `)
		default:
			return nil, fmt.Errorf("unexpected host")
		}
	})}
	cards, err := searchWeb(context.Background(), client, "星际牛仔", "1998 · TV 动画", "导演", now)
	if err != nil || len(cards) != 2 {
		t.Fatalf("cards=%+v err=%v", cards, err)
	}
	if !strings.Contains(cards[0].Text, "渡辺信一郎") || cards[0].Href != "https://bgm.tv/subject/253" || cards[0].Image == "" || cards[0].PublishedAt != "" || cards[0].RetrievedAt != now.Format(time.RFC3339) || cards[1].Image != "" {
		t.Fatalf("bad attribution: %+v", cards)
	}
	again, err := searchWeb(context.Background(), client, "星际牛仔", "1998 · TV 动画", "作曲", now.Add(time.Minute))
	if err != nil || len(again) < 1 || cards[0].ID != again[0].ID {
		t.Fatal("expected same source ID across searches")
	}
}

func TestSearchWebNewsDatesAndFailure(t *testing.T) {
	client := &http.Client{Transport: searchTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "zh.wikipedia.org" {
			return searchResponse(200, `{"query":{"pages":[{"title":"星際牛仔","langlinks":[{"title":"Cowboy Bebop"}]}]}}`)
		}
		if req.URL.Host != "news.google.com" || req.URL.Query().Get("q") != `("星际牛仔" OR "星際牛仔" OR "Cowboy Bebop") when:90d` {
			return nil, fmt.Errorf("unexpected request: %v", req.URL)
		}
		return searchResponse(200, `<rss><channel>
<item><title>星际牛仔 访谈 - 甲报</title><link>https://news.google.com/rss/articles/a</link><source>甲报</source><pubDate>Thu, 01 Jan 2026 09:00:00 GMT</pubDate></item>
<item><title>Cowboy Bebop 特展 - 乙报</title><link>https://news.google.com/rss/articles/b</link><source>乙报</source><pubDate>Fri, 02 Jan 2026 09:00:00 GMT</pubDate></item>
<item><title>星際牛仔 当年首播 - 甲报</title><link>https://news.google.com/rss/articles/old</link><source>甲报</source><pubDate>Fri, 02 Jan 2015 09:00:00 GMT</pubDate></item>
<item><title>星际牛仔 外部链接</title><link>https://example.org/</link><source>丙报</source><pubDate>Fri, 02 Jan 2026 09:00:00 GMT</pubDate></item>
</channel></rss>`)
	})}
	now := time.Date(2026, 1, 3, 0, 0, 0, 0, time.UTC)
	cards, err := searchWeb(context.Background(), client, "星际牛仔", "", "星际牛仔最近有什么最新消息？", now)
	if err != nil || len(cards) != 2 || cards[0].Source != "乙报" || cards[0].PublishedAt != "2026-01-02T09:00:00Z" || !strings.Contains(cards[0].Text, "新闻标题") {
		t.Fatalf("cards=%+v err=%v", cards, err)
	}
	client.Transport = searchTransport(func(*http.Request) (*http.Response, error) { return searchResponse(503, "unavailable") })
	if cards, err := searchWeb(context.Background(), client, "星际牛仔", "", "最新消息", now); err == nil || len(cards) > 0 {
		t.Fatal("provider outage reported as empty evidence")
	}
}

func TestSearchWebFallsBackFromSpecificNewsQuery(t *testing.T) {
	var queries []string
	client := &http.Client{Transport: searchTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "zh.wikipedia.org" {
			return searchResponse(200, `{"query":{"pages":[{"title":"星際牛仔","langlinks":[{"title":"Cowboy Bebop"}]}]}}`)
		}
		queries = append(queries, req.URL.Query().Get("q"))
		if len(queries) == 1 {
			return searchResponse(200, `<rss><channel/></rss>`)
		}
		return searchResponse(200, `<rss><channel><item><title>星際牛仔 特展 - 某报</title><link>https://news.google.com/rss/articles/e</link><source>某报</source><pubDate>Thu, 01 Jan 2026 20:00:00 GMT</pubDate></item></channel></rss>`)
	})}
	query := "Cowboy Bebop latest news 星际牛仔 最新报道 Cowboy Bebop official news カウボーイビバップ 最新ニュース 时间线"
	cards, err := searchWeb(context.Background(), client, "星际牛仔", "1998", query, time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC))
	if err != nil || len(queries) != 2 || queries[0] == queries[1] || strings.Contains(queries[1], "official") || len(cards) != 1 || !strings.HasPrefix(cards[0].Text, "按作品名检索") {
		t.Fatalf("queries=%v cards=%+v err=%v", queries, cards, err)
	}
}

func TestSearchWebWikiEdition(t *testing.T) {
	client := &http.Client{Transport: searchTransport(func(*http.Request) (*http.Response, error) {
		return searchResponse(200, `{"query":{"pages":[
			{"title":"星際牛仔 (2021年電視劇)","extract":"《星际牛仔》是美国科幻电视剧。","fullurl":"https://zh.wikipedia.org/wiki/Cowboy"},
			{"title":"山寺宏一","extract":"1998 年参与了《星际牛仔》配音，2021 年也曾获奖。","fullurl":"https://zh.wikipedia.org/wiki/Voice"}]}}`)
	})}
	s := sourceSearch{client, "星际牛仔", "1998 · TV 动画", "阿西莫夫 角色", time.Now()}
	cards, err := s.wikipedia(t.Context())
	if err != nil || len(cards) != 1 || cards[0].Title != "山寺宏一" {
		t.Fatalf("expected only relevant cross-work biography: %+v %v", cards, err)
	}
	for _, q := range []string{"比较两个不同版本的阿西莫夫", "2021 版阿西莫夫", "真人版有什么变化"} {
		s.query = q
		cards, err = s.wikipedia(t.Context())
		if err != nil || len(cards) != 2 {
			t.Fatalf("explicit adaptation %s: %+v %v", q, cards, err)
		}
	}
}

func TestSearchWebFallsBackToBaikeMoegirlAndAniList(t *testing.T) {
	now := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	client := &http.Client{Transport: searchTransport(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Host {
		case "api.bgm.tv", "zh.wikipedia.org":
			return nil, fmt.Errorf("blocked in region")
		case "baike.baidu.com":
			if req.URL.Query().Get("bk_key") == "药屋少女的呢喃" {
				return searchResponse(200, `{"id":20979705,"title":"药屋少女的呢喃","desc":"日向夏著作的轻小说","abstract":"在宫廷与花街解开药理谜案的故事。","url":"https://baike.baidu.com/item/20979705","card":[{"name":"作者","value":["日向夏"]}]}`)
			}
			return searchResponse(200, `{}`)
		case "mzh.moegirl.org.cn":
			return searchResponse(200, `<html><head><meta name="description" content="《药屋少女的呢喃》萌娘百科条目。"></head><body><p>赵迂是《药屋少女的呢喃》中在花街与猫猫同行的孩子，喜欢画画。</p></body></html>`)
		case "graphql.anilist.co":
			return searchResponse(200, `{"data":{"Media":{"siteUrl":"https://anilist.co/anime/161645","seasonYear":2023,"episodes":24,"title":{"native":"薬屋のひとりごと","romaji":"Kusuriya no Hitorigoto","english":"The Apothecary Diaries"},"description":"Maomao solves court mysteries.","studios":{"nodes":[{"name":"OLM"}]},"characters":{"edges":[]}}}}`)
		default:
			return nil, fmt.Errorf("unexpected host %s", req.URL.Host)
		}
	})}
	cards, err := searchWeb(context.Background(), client, "药屋少女的呢喃", "2026 TV · 第三季", "赵迂", now)
	if err != nil || len(cards) != 3 {
		t.Fatalf("expected 3 fallback cards, got %+v err=%v", cards, err)
	}
	if cards[0].Source != "百度百科" || cards[1].Source != "萌娘百科" || cards[2].Source != "AniList" {
		t.Fatalf("unexpected fallback sources: %+v", cards)
	}
	if !strings.Contains(cards[1].Text, "赵迂") {
		t.Fatalf("expected moegirl snippet to contain character query: %+v", cards[1])
	}
}

func TestSearchWebLive(t *testing.T) {
	if os.Getenv("FOLIO_TEST_LIVE_SEARCH") != "1" {
		t.Skip("opt-in public network check")
	}
	for _, query := range []string{"星际牛仔 导演", "斯派克由哪位声优配音", "Cowboy Bebop latest news 星际牛仔 最新报道 Cowboy Bebop official news カウボーイビバップ 最新ニュース 时间线"} {
		cards, err := SearchWeb(t.Context(), "星际牛仔", "1998 · TV 动画", query)
		if err != nil || len(cards) == 0 {
			t.Fatalf("%s: no live sources (%v)", query, err)
		}
		if voiceQuestion(query) && !strings.Contains(cards[0].Text, "山寺宏一") {
			t.Fatalf("expected cast credits from correct edition: %+v", cards)
		}
		for _, card := range cards {
			if card.Kind != "web" || card.Href == "" || card.RetrievedAt == "" {
				t.Fatalf("invalid card: %+v", card)
			}
			t.Logf("%s: %s (%s), image=%t", query, card.Title, card.Source, card.Image != "")
		}
	}
}

func TestSanitizeWebCardFieldsAndThumbnails(t *testing.T) {
	card := Card{Kind: "web", Title: "&lt;b&gt;配音资料&lt;/b&gt;\u202e", Text: "配音：示例演员 &amp;lt;script&amp;gt;hidden()&amp;lt;/script&amp;gt;",
		Image: "https://lain.bgm.tv/pic/cover/m/fixture.png"}
	clean := sanitizeWebCard(card)
	if clean.Title != "配音资料" || clean.Text != "配音：示例演员" || clean.Image != card.Image {
		t.Fatalf("sanitized card: %+v", clean)
	}
	for _, url := range []string{"http://lain.bgm.tv/fixture.png", "https://lain.bgm.tv/fixture.png?token=private",
		"https://lain.bgm.tv/fixture.png#fragment", "https://lain.bgm.tv/unknown", "https://unverified.example.test/fixture.png",
		"javascript:fixture", "https://name@lain.bgm.tv/fixture.png"} {
		card.Image = url
		if got := sanitizeWebCard(card).Image; got != "" {
			t.Errorf("unverified thumbnail %q survived", got)
		}
	}
}

func TestBangumiCastMatchesUniqueGivenName(t *testing.T) {
	roster := `[{"name":"云母坂真理奈","actors":[{"name":"示例演员"}]},{"name":"东直树","actors":[{"name":"甲"}]},{"name":"西直树","actors":[{"name":"乙"}]}]`
	client := &http.Client{Transport: searchTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path != "/v0/subjects/123/characters" {
			return nil, fmt.Errorf("unexpected roster path %s", req.URL.Path)
		}
		return searchResponse(200, roster)
	})}
	search := sourceSearch{client: client, query: "这版真理奈由谁配音？"}
	cards, err := search.cast(context.Background(), 123)
	if err != nil || len(cards) != 1 || !strings.Contains(cards[0].Text, "示例演员") || strings.Contains(cards[0].Text, "直树") {
		t.Fatalf("unique suffix: %+v, %v", cards, err)
	}
	search.query = "直树的配音是谁？"
	cards, err = search.cast(context.Background(), 123)
	if err != nil || len(cards) != 0 {
		t.Fatalf("ambiguous suffix: %+v, %v", cards, err)
	}
}
