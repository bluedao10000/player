package exploration

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"folio.local/apps/agent/internal/netroute"
)

const maxSearchResponse = 1 << 20

var (
	webImageExtension = regexp.MustCompile(`(?i)\.(?:jpe?g|png|webp|avif|gif)$`)
	webUnclosedBlock  = regexp.MustCompile(`(?is)<(?:script|style|noscript|svg)\b.*$`)
	searchSlots       = make(chan struct{}, 6)
	searchHTTP        = &http.Client{
		Timeout:       8 * time.Second,
		Transport:     netroute.DefaultTransport(),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	highlight         = regexp.MustCompile(`</?span(?: [^>]{0,80})?>`)
	htmlTag           = regexp.MustCompile(`<[^>]+>`)
	htmlBlockNoise    = regexp.MustCompile(`(?is)<(?:script|style|noscript|svg)[^>]*>.*?</(?:script|style|noscript|svg)>`)
	htmlParagraph     = regexp.MustCompile(`(?is)<(?:p|li|dd)[^>]*>(.*?)</(?:p|li|dd)>`)
	metaDescription   = regexp.MustCompile(`(?is)<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']+)["']`)
	editionQualifier  = regexp.MustCompile(`^(.+?)\s*[（(]([^（）()]+)[）)]$`)
	editionMedium     = regexp.MustCompile(`(?i)真人|live[- ]action|动画|動畫|动漫|動畫版|anime|animated|电视剧|電視劇|影集|剧集|劇集|tv series|television series|电影|電影|film|movie`)
	editionComparison = regexp.MustCompile(`(?i)各版|两版|兩版|另一版|其他版本|不同版本|改编版本|改編版本|remake|adaptations|versions`)
	comparisonTerm    = regexp.MustCompile(`(?i)比较|比較|对比|對比|区别|區別|差异|差異|compare|difference|versus`)
	editionYear       = regexp.MustCompile(`\b(?:19|20)\d{2}\b`)
)

// SearchWeb queries public indexes. Neither the model nor a search result can choose
// the server that receives a request. A failed provider never becomes evidence.
func SearchWeb(ctx context.Context, workTitle, edition, query string) ([]Card, error) {
	workTitle, query = compact(workTitle, 200), compact(query, 250)
	if workTitle == "" || query == "" {
		return nil, errors.New("empty work or search query")
	}
	select {
	case searchSlots <- struct{}{}:
		defer func() { <-searchSlots }()
	default:
		return nil, errors.New("web search busy")
	}
	searchCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	return searchWeb(searchCtx, searchHTTP, workTitle, edition, query, time.Now().UTC())
}

type sourceSearch struct {
	client                *http.Client
	title, edition, query string
	now                   time.Time
}

func searchWeb(ctx context.Context, client *http.Client, workTitle, edition, query string, now time.Time) ([]Card, error) {
	s := sourceSearch{client, workTitle, edition, query, now}
	providers := []func(context.Context) ([]Card, error){s.catalog, s.wikipedia}
	if currentQuestion(query) {
		// A catalog description cannot substantiate what has been announced recently.
		providers = []func(context.Context) ([]Card, error){s.news}
	}
	type result struct {
		cards []Card
		err   error
	}
	results := make([]result, len(providers))
	var wg sync.WaitGroup
	for i, provider := range providers {
		wg.Go(func() { results[i].cards, results[i].err = provider(ctx) })
	}
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var cards []Card
	failed := 0
	for _, r := range results {
		if r.err != nil {
			failed++
			continue
		}
		cards = append(cards, r.cards...)
	}
	if len(cards) == 0 && !currentQuestion(query) {
		fallbacks := []func(context.Context) ([]Card, error){s.baike, s.moegirl, s.anilist}
		fbResults := make([]result, len(fallbacks))
		var fbWG sync.WaitGroup
		for i, provider := range fallbacks {
			fbWG.Go(func() { fbResults[i].cards, fbResults[i].err = provider(ctx) })
		}
		fbWG.Wait()
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		for _, r := range fbResults {
			if r.err != nil {
				failed++
				continue
			}
			cards = append(cards, r.cards...)
		}
	}
	if len(cards) == 0 && failed > 0 {
		return nil, errors.New("web search sources unavailable")
	}
	for i, card := range cards {
		cards[i] = sanitizeWebCard(card)
	}
	return cards, nil
}

func compact(s string, limit int) string {
	r := []rune(strings.Join(strings.Fields(s), " "))
	if len(r) > limit {
		return strings.TrimSpace(string(r[:limit-1])) + "…"
	}
	return string(r)
}

func currentQuestion(q string) bool {
	q = strings.ToLower(q)
	for _, term := range []string{"最新", "最近", "近期", "新闻", "消息", "近况", "公告", "新作", "新番", "新消息", "官宣", "即将", "本月", "本周", "今天", "latest", "recent", "news", "announce", "upcoming", "近來", "新聞", "新作情報", "最新情報"} {
		if strings.Contains(q, term) {
			return true
		}
	}
	return false
}

// Only provider hosts are used to fetch data. Public links and image references
// in their responses also have a narrow per-provider allowlist.
func sourceURL(raw, host string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host != host || u.Path == "" {
		return ""
	}
	u.Fragment = ""
	return u.String()
}

func (s sourceSearch) request(ctx context.Context, endpoint string, body []byte) ([]byte, error) {
	method := http.MethodGet
	if len(body) > 0 {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Folio-Reader/1.0 (+https://github.com/bluedao10000/player)")
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("index status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxSearchResponse+1))
	if len(b) > maxSearchResponse {
		return nil, errors.New("index response too large")
	}
	return b, err
}

func (s sourceSearch) card(title, excerpt, href, publisher string) Card {
	hash := sha256.Sum256([]byte(href))
	return Card{ID: "web/" + hex.EncodeToString(hash[:16]), Kind: "web", Title: compact(title, 240), Text: compact(excerpt, 1000),
		Href: href, Source: compact(publisher, 150), RetrievedAt: s.now.Format(time.RFC3339)}
}

type catalogSubject struct {
	ID             int
	Type           int
	NSFW           bool
	Name           string
	NameCN         string `json:"name_cn"`
	Date, Platform string
	Images         struct{ Common string }
	InfoBox        []struct {
		Key   string
		Value json.RawMessage
	}
}

func (s sourceSearch) catalog(ctx context.Context) ([]Card, error) {
	for _, differentMedium := range []string{"真人", "小说", "漫画", "游戏", "原创短篇"} {
		if strings.Contains(s.edition, differentMedium) {
			return nil, nil
		}
	}
	payload, err := json.Marshal(map[string]any{"keyword": s.title, "filter": map[string]any{"type": []int{2}, "nsfw": false}})
	if err != nil {
		return nil, err
	}
	b, err := s.request(ctx, "https://api.bgm.tv/v0/search/subjects?limit=8", payload)
	if err != nil {
		return nil, err
	}
	var response struct{ Data []catalogSubject }
	if err = json.Unmarshal(b, &response); err != nil {
		return nil, err
	}
	if response.Data == nil {
		return nil, errors.New("invalid catalog search response")
	}
	var matches []catalogSubject
	year := editionYear.FindString(s.edition)
	for _, v := range response.Data {
		if v.ID <= 0 || v.Type != 2 || v.NSFW || !v.matchesTitle(s.title) {
			continue
		}
		if year != "" && !strings.HasPrefix(v.Date, year+"-") {
			continue
		}
		if (strings.Contains(s.edition, "TV") && v.Platform != "" && !strings.EqualFold(v.Platform, "TV")) ||
			(strings.Contains(s.edition, "剧场版") && v.Platform != "" && v.Platform != "剧场版") {
			continue
		}
		matches = append(matches, v)
	}
	// An unresolved choice between editions cannot substantiate a version-specific fact.
	if len(matches) != 1 {
		return nil, nil
	}
	v := matches[0]
	lines := []string{}
	if v.Platform != "" {
		lines = append(lines, "形式："+v.Platform)
	}
	if v.Date != "" {
		lines = append(lines, "条目收录的开播日期："+v.Date)
	}
	var other []string
	for _, field := range v.InfoBox {
		var value string
		if err := json.Unmarshal(field.Value, &value); err != nil || strings.TrimSpace(value) == "" {
			continue
		}
		line := field.Key + "：" + compact(value, 120)
		if strings.Contains(s.query, field.Key) && field.Key != "" {
			lines = append(lines, line)
			continue
		}
		switch field.Key {
		case "导演", "原作", "音乐", "动画制作", "人物设定", "系列构成", "播放电视台", "话数":
			other = append(other, line)
		}
	}
	lines = append(lines, other...)
	if len(lines) == 0 {
		return nil, nil
	}
	card := s.card(s.title, strings.Join(lines, "；"), "https://bgm.tv/subject/"+strconv.Itoa(v.ID), "Bangumi 番组计划")
	card.Image = sourceURL(v.Images.Common, "lain.bgm.tv")
	if voiceQuestion(s.query) {
		cast, err := s.cast(ctx, v.ID)
		if err != nil {
			return nil, err
		}
		return append(cast, card), nil
	}
	return []Card{card}, nil
}

func (v catalogSubject) matchesTitle(title string) bool {
	if strings.EqualFold(v.Name, title) || strings.EqualFold(v.NameCN, title) {
		return true
	}
	for _, field := range v.InfoBox {
		if field.Key != "别名" {
			continue
		}
		var aliases []struct{ V string }
		if json.Unmarshal(field.Value, &aliases) != nil {
			continue
		}
		for _, alias := range aliases {
			if strings.EqualFold(alias.V, title) {
				return true
			}
		}
	}
	return false
}

func voiceQuestion(q string) bool {
	q = strings.ToLower(q)
	for _, term := range []string{"配音", "声优", "聲優", "声優", "配役", "声演", "voice actor", "voice cast", "voiced"} {
		if strings.Contains(q, term) {
			return true
		}
	}
	return false
}

// The cast roster and its canonical public link belong to the exact subject ID
// resolved above. A search for a character does not cross adaptation boundaries.
func (s sourceSearch) cast(ctx context.Context, id int) ([]Card, error) {
	b, err := s.request(ctx, "https://api.bgm.tv/v0/subjects/"+strconv.Itoa(id)+"/characters", nil)
	if err != nil {
		return nil, err
	}
	var cast []struct {
		Name, Relation string
		Actors         []struct{ Name string }
		Images         struct{ Medium string }
	}
	if err = json.Unmarshal(b, &cast); err != nil {
		return nil, err
	}
	var roster []visiblePerson
	for i, person := range cast {
		roster = append(roster, visiblePerson{Slug: strconv.Itoa(i), Name: person.Name})
	}
	chosen, ambiguous := matchNamedPeople(roster, s.query)
	if ambiguous {
		return nil, nil
	}
	lines := []string{}
	image := ""
	for i, person := range cast {
		if person.Name == "" {
			continue
		}
		names := []string{}
		for _, actor := range person.Actors {
			if actor.Name != "" {
				names = append(names, actor.Name)
			}
		}
		if len(names) == 0 {
			continue
		}
		line := person.Name + "（" + person.Relation + "） · 配音：" + strings.Join(names, "、")
		if len(chosen) > 0 {
			if chosen[strconv.Itoa(i)] {
				lines = append(lines, line)
				if len(chosen) == 1 {
					image = sourceURL(person.Images.Medium, "lain.bgm.tv")
				}
			}
		} else if len(lines) < 14 {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return nil, nil
	}
	card := s.card(s.title+" · 角色与配音", strings.Join(lines, "；"), "https://bgm.tv/subject/"+strconv.Itoa(id)+"/characters", "Bangumi 番组计划")
	card.Image = image
	return []Card{card}, nil
}

// Restrict only a disambiguated title for this work. Years in a person's
// biography or a news excerpt aren't labels for the adaptation being consulted.
func (s sourceSearch) otherWikiEdition(title, extract string) bool {
	parts := editionQualifier.FindStringSubmatch(title)
	if len(parts) != 3 || !editionMedium.MatchString(parts[2]) {
		return false
	}
	base := strings.TrimSpace(parts[1])
	if !strings.EqualFold(base, s.title) && !strings.HasPrefix(extract, "《"+s.title+"》") {
		return false
	}
	if editionComparison.MatchString(s.query) || (comparisonTerm.MatchString(s.query) && (editionMedium.MatchString(s.query) || strings.Contains(s.query, "版本"))) {
		return false
	}
	year := editionYear.FindString(parts[2])
	if year != "" && strings.Contains(s.query, year) {
		return false
	}
	medium := func(text string) string {
		match := strings.ToLower(editionMedium.FindString(text))
		switch match {
		case "真人", "live-action", "live action", "电视剧", "電視劇":
			return "live"
		case "动画", "動畫", "动漫", "動畫版", "anime", "animated":
			return "anime"
		}
		return ""
	}
	candidate, current := medium(parts[2]), medium(s.edition)
	if candidate != "" && candidate != current && medium(s.query) == candidate {
		return false
	}
	workYear := editionYear.FindString(s.edition)
	return (year != "" && workYear != "" && year != workYear) || (candidate != "" && current != "" && candidate != current)
}

func (s sourceSearch) wikipedia(ctx context.Context) ([]Card, error) {
	host := "en.wikipedia.org"
	if strings.IndexFunc(s.title, func(r rune) bool { return unicode.Is(unicode.Han, r) }) >= 0 {
		host = "zh.wikipedia.org"
	}
	search := strings.TrimSpace(s.title + " " + strings.ReplaceAll(s.query, s.title, ""))
	params := url.Values{"action": {"query"}, "generator": {"search"}, "gsrsearch": {search}, "gsrlimit": {"3"}, "gsrprop": {"snippet"},
		"prop": {"info|extracts|pageimages"}, "explaintext": {"1"}, "exintro": {"1"}, "exlimit": {"3"}, "exchars": {"1100"},
		"inprop": {"url"}, "piprop": {"thumbnail"}, "pithumbsize": {"400"}, "format": {"json"}, "formatversion": {"2"}, "variant": {"zh-cn"}}
	b, err := s.request(ctx, "https://"+host+"/w/api.php?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	var response struct {
		Error json.RawMessage
		Query struct {
			Pages []struct {
				Title, Extract, FullURL, Snippet string
				Index                            int
				Thumbnail                        struct{ Source string }
			}
		}
	}
	if err = json.Unmarshal(b, &response); err != nil {
		return nil, err
	}
	if len(response.Error) > 0 {
		return nil, errors.New("encyclopedia search unavailable")
	}
	sort.SliceStable(response.Query.Pages, func(i, j int) bool { return response.Query.Pages[i].Index < response.Query.Pages[j].Index })
	var cards []Card
	for _, p := range response.Query.Pages {
		href := sourceURL(p.FullURL, host)
		if href == "" || strings.TrimSpace(p.Extract) == "" || s.otherWikiEdition(p.Title, p.Extract) {
			continue
		}
		snippet := html.UnescapeString(highlight.ReplaceAllString(p.Snippet, ""))
		if !strings.Contains(strings.ToLower(p.Title+" "+p.Extract+" "+snippet), strings.ToLower(s.title)) {
			continue
		}
		excerpt := compact(p.Extract, 450)
		if snippet != "" {
			excerpt = "检索命中：" + compact(snippet, 360) + "。条目简介：" + excerpt
		}
		card := s.card(p.Title, excerpt, href, "Wikipedia")
		card.Image = sourceURL(p.Thumbnail.Source, "upload.wikimedia.org")
		cards = append(cards, card)
	}
	return cards, nil
}

// The title lookup follows Wikipedia's edition-independent spelling redirects
// (e.g. simplified to traditional Chinese) and its explicit language link.
// Names inferred by the model are not treated as aliases.
func (s sourceSearch) newsNames(ctx context.Context) []string {
	names := []string{s.title}
	host, lang := "en.wikipedia.org", "zh"
	if strings.IndexFunc(s.title, func(r rune) bool { return unicode.Is(unicode.Han, r) }) >= 0 {
		host, lang = "zh.wikipedia.org", "en"
	}
	params := url.Values{"action": {"query"}, "titles": {s.title}, "redirects": {"1"}, "converttitles": {"1"}, "prop": {"langlinks"}, "lllang": {lang}, "format": {"json"}, "formatversion": {"2"}}
	aliasCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	b, err := s.request(aliasCtx, "https://"+host+"/w/api.php?"+params.Encode(), nil)
	if err != nil {
		return names
	}
	var result struct {
		Query struct {
			Pages []struct {
				Title     string
				Missing   bool
				Langlinks []struct{ Title string }
			}
		}
	}
	if json.Unmarshal(b, &result) != nil || len(result.Query.Pages) != 1 || result.Query.Pages[0].Missing {
		return names
	}
	add := func(name string) {
		if name == "" || len([]rune(name)) > 150 {
			return
		}
		for _, existing := range names {
			if strings.EqualFold(existing, name) {
				return
			}
		}
		names = append(names, name)
	}
	page := result.Query.Pages[0]
	add(page.Title)
	for _, translation := range page.Langlinks {
		add(translation.Title)
	}
	return names
}

func newsDays(query string) int {
	lower := strings.ToLower(query)
	switch {
	case strings.Contains(lower, "今天") || strings.Contains(lower, "today"):
		return 1
	case strings.Contains(lower, "本周") || strings.Contains(lower, "一周") || strings.Contains(lower, "this week"):
		return 7
	case strings.Contains(lower, "本月") || strings.Contains(lower, "一个月") || strings.Contains(lower, "this month"):
		return 30
	default:
		return 90
	}
}

func (s sourceSearch) news(ctx context.Context) ([]Card, error) {
	names := s.newsNames(ctx)
	// Strip generic recency phrases, retaining requested subjects such as soundtracks or exhibitions.
	q := strings.ToLower(strings.ReplaceAll(s.query, s.title, " "))
	q = strings.NewReplacer("有什么", " ", "有没有", " ", "有哪些", " ", "最新的", " ", "最近的", " ", "最新", " ", "最近", " ", "近期", " ",
		"新闻", " ", "消息", " ", "资讯", " ", "公告", " ", "近况", " ", "latest", " ", "recent", " ", "news", " ", "本周", " ", "本月", " ", "今天", " ", "一周", " ", "一个月", " ", "this week", " ", "this month", " ", "today", " ", "？", " ", "?", " ").Replace(q)
	q = strings.TrimSpace(strings.Trim(q, " 《》「」的呢吗。"))
	terms := make([]string, 0, len(names))
	for _, name := range names {
		terms = append(terms, `"`+strings.ReplaceAll(name, `"`, "")+`"`)
	}
	search := "(" + strings.Join(terms, " OR ") + ")"
	if q != "" {
		search += " " + q
	}
	days := newsDays(s.query)
	search += " when:" + strconv.Itoa(days) + "d"
	cards, err := s.newsFeed(ctx, search, names, days)
	if err != nil || len(cards) > 0 || q == "" {
		return cards, err
	}
	// A narrow query can have no hits even if there is recent coverage of this
	// work. Explicitly mark the broader retrieval so synthesis can judge whether
	// a headline substantiates the user's specific topic.
	broad := "(" + strings.Join(terms, " OR ") + ") when:" + strconv.Itoa(days) + "d"
	cards, err = s.newsFeed(ctx, broad, names, days)
	for i := range cards {
		cards[i].Text = "按作品名检索；" + cards[i].Text
	}
	return cards, err
}

func (s sourceSearch) newsFeed(ctx context.Context, search string, names []string, days int) ([]Card, error) {
	params := url.Values{"q": {search}, "hl": {"zh-CN"}, "gl": {"CN"}, "ceid": {"CN:zh-Hans"}}
	b, err := s.request(ctx, "https://news.google.com/rss/search?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	var feed struct {
		XMLName xml.Name `xml:"rss"`
		Items   []struct {
			Title     string `xml:"title"`
			Link      string `xml:"link"`
			Date      string `xml:"pubDate"`
			Publisher string `xml:"source"`
		} `xml:"channel>item"`
	}
	if err = xml.Unmarshal(b, &feed); err != nil {
		return nil, err
	}
	var cards []Card
	seen := map[string]bool{}
	for _, item := range feed.Items {
		publisher := strings.TrimSpace(item.Publisher)
		title := strings.TrimSpace(strings.TrimSuffix(item.Title, " - "+publisher))
		href := sourceURL(item.Link, "news.google.com")
		matchesWork := false
		for _, name := range names {
			if strings.Contains(strings.ToLower(title), strings.ToLower(name)) {
				matchesWork = true
				break
			}
		}
		date, err := http.ParseTime(item.Date)
		if err != nil || date.After(s.now) || date.Before(s.now.AddDate(0, 0, -days)) {
			continue
		}
		if publisher == "" || title == "" || !strings.HasPrefix(href, "https://news.google.com/rss/articles/") || seen[href] || !matchesWork {
			continue
		}
		seen[href] = true
		card := s.card(title, date.UTC().Format("2006-01-02")+" 报道，新闻标题："+title, href, publisher)
		card.PublishedAt = date.UTC().Format(time.RFC3339)
		cards = append(cards, card)
	}
	sort.SliceStable(cards, func(i, j int) bool { return cards[i].PublishedAt > cards[j].PublishedAt })
	return cards[:min(len(cards), 4)], nil
}

func stripHTML(raw string) string {
	cleaned := htmlBlockNoise.ReplaceAllString(raw, " ")
	cleaned = htmlTag.ReplaceAllString(cleaned, " ")
	return strings.Join(strings.Fields(html.UnescapeString(cleaned)), " ")
}

func (s sourceSearch) querySubjects() []string {
	raw := strings.ReplaceAll(s.query, s.title, " ")
	stop := map[string]bool{
		"作品资料": true, "角色": true, "人物": true, "剧情": true, "设定": true, "故事": true, "背景": true,
		"简介": true, "介绍": true, "是谁": true, "什么": true, "怎样": true, "怎么": true, "哪些": true,
	}
	var out []string
	seen := map[string]bool{}
	for _, term := range strings.FieldsFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsPunct(r) }) {
		if len([]rune(term)) < 2 || stop[term] || seen[term] {
			continue
		}
		seen[term] = true
		out = append(out, term)
		if len(out) == 3 {
			break
		}
	}
	return out
}

type baikeLemma struct {
	ID       int    `json:"id"`
	Title    string `json:"title"`
	Desc     string `json:"desc"`
	Abstract string `json:"abstract"`
	URL      string `json:"url"`
	Image    string `json:"image"`
	Card     []struct {
		Name  string   `json:"name"`
		Value []string `json:"value"`
	} `json:"card"`
}

func (s sourceSearch) fetchBaikeLemma(ctx context.Context, key string) (baikeLemma, bool, error) {
	params := url.Values{
		"scope":     {"103"},
		"format":    {"json"},
		"appid":     {"379020"},
		"bk_key":    {key},
		"bk_length": {"800"},
	}
	b, err := s.request(ctx, "https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?"+params.Encode(), nil)
	if err != nil {
		return baikeLemma{}, false, err
	}
	var lemma baikeLemma
	if err := json.Unmarshal(b, &lemma); err != nil {
		return baikeLemma{}, false, err
	}
	if lemma.ID <= 0 || strings.TrimSpace(lemma.Title) == "" {
		return baikeLemma{}, false, nil
	}
	return lemma, true, nil
}

func formatBaikeLemma(lemma baikeLemma, query string) string {
	var parts []string
	if desc := strings.TrimSpace(lemma.Desc); desc != "" {
		parts = append(parts, desc)
	}
	if abs := strings.TrimSpace(stripHTML(lemma.Abstract)); abs != "" {
		parts = append(parts, compact(abs, 520))
	}
	wanted := map[string]bool{
		"中文名": true, "外文名": true, "原版名称": true, "别名": true, "作者": true, "原作": true,
		"导演": true, "编剧": true, "配音": true, "主要配音": true, "声优": true, "动画制作": true,
		"音乐": true, "首播时间": true, "集数": true, "登场作品": true, "身份": true, "性别": true,
	}
	var fields []string
	for _, field := range lemma.Card {
		name := strings.TrimSpace(field.Name)
		if name == "" || len(field.Value) == 0 {
			continue
		}
		if !wanted[name] && !strings.Contains(query, name) {
			continue
		}
		val := strings.Join(field.Value, "、")
		val = stripHTML(val)
		if val == "" {
			continue
		}
		fields = append(fields, name+"："+compact(val, 100))
		if len(fields) == 8 {
			break
		}
	}
	if len(fields) > 0 {
		parts = append(parts, strings.Join(fields, "；"))
	}
	return strings.Join(parts, "。")
}

func (s sourceSearch) baike(ctx context.Context) ([]Card, error) {
	var cards []Card
	workLemma, ok, err := s.fetchBaikeLemma(ctx, s.title)
	if err != nil {
		return nil, err
	}
	if ok {
		href := sourceURL(workLemma.URL, "baike.baidu.com")
		if href == "" {
			href = "https://baike.baidu.com/item/" + url.PathEscape(workLemma.Title)
		}
		if body := formatBaikeLemma(workLemma, s.query); body != "" {
			card := s.card(workLemma.Title, body, href, "百度百科")
			card.Image = sourceURL(workLemma.Image, "bkimg.cdn.bcebos.com")
			cards = append(cards, card)
		}
	}
	for _, subject := range s.querySubjects() {
		lemma, found, fetchErr := s.fetchBaikeLemma(ctx, subject)
		if fetchErr != nil || !found {
			continue
		}
		body := formatBaikeLemma(lemma, s.query)
		combined := strings.ToLower(lemma.Title + " " + lemma.Desc + " " + body)
		if !strings.Contains(combined, strings.ToLower(s.title)) {
			continue
		}
		href := sourceURL(lemma.URL, "baike.baidu.com")
		if href == "" {
			href = "https://baike.baidu.com/item/" + url.PathEscape(lemma.Title)
		}
		card := s.card(lemma.Title, body, href, "百度百科")
		card.Image = sourceURL(lemma.Image, "bkimg.cdn.bcebos.com")
		cards = append([]Card{card}, cards...)
		break
	}
	return cards, nil
}

func (s sourceSearch) moegirl(ctx context.Context) ([]Card, error) {
	if strings.IndexFunc(s.title, func(r rune) bool { return unicode.Is(unicode.Han, r) }) < 0 {
		return nil, nil
	}
	href := "https://mzh.moegirl.org.cn/" + url.PathEscape(s.title)
	b, err := s.request(ctx, href, nil)
	if err != nil {
		return nil, err
	}
	raw := string(b)
	subjects := s.querySubjects()
	var snippets []string
	seen := map[string]bool{}
	addSnippet := func(text string) {
		text = compact(text, 280)
		if len([]rune(text)) < 10 || seen[text] {
			return
		}
		seen[text] = true
		snippets = append(snippets, text)
	}
	if m := metaDescription.FindStringSubmatch(raw); len(m) == 2 {
		addSnippet(html.UnescapeString(m[1]))
	}
	matches := htmlParagraph.FindAllStringSubmatch(raw, 400)
	if len(subjects) > 0 {
		for _, m := range matches {
			text := stripHTML(m[1])
			if len([]rune(text)) < 8 {
				continue
			}
			lower := strings.ToLower(text)
			for _, term := range subjects {
				if strings.Contains(lower, term) {
					addSnippet(text)
					break
				}
			}
			if len(snippets) >= 4 {
				break
			}
		}
	}
	if len(snippets) == 0 {
		for _, m := range matches {
			text := stripHTML(m[1])
			if strings.Contains(text, s.title) && len([]rune(text)) >= 16 {
				addSnippet(text)
				if len(snippets) >= 2 {
					break
				}
			}
		}
	}
	if len(snippets) == 0 {
		return nil, nil
	}
	return []Card{s.card(s.title+" · 萌娘百科", strings.Join(snippets, " "), href, "萌娘百科")}, nil
}

func (s sourceSearch) anilist(ctx context.Context) ([]Card, error) {
	gql := `query ($search: String) {
		Media(search: $search, type: ANIME) {
			siteUrl
			seasonYear
			episodes
			title { native romaji english }
			description(asHtml: false)
			studios(isMain: true) { nodes { name } }
			characters(perPage: 10, sort: ROLE) {
				edges {
					role
					node { name { full native } description(asHtml: false) }
					voiceActors(language: JAPANESE) { name { full native } }
				}
			}
		}
	}`
	search := s.title
	if subjects := s.querySubjects(); len(subjects) > 0 {
		for _, term := range subjects {
			if strings.IndexFunc(term, func(r rune) bool { return r > 127 }) < 0 && len(term) >= 4 {
				search = term
				break
			}
		}
	}
	payload, err := json.Marshal(map[string]any{
		"query":     gql,
		"variables": map[string]any{"search": search},
	})
	if err != nil {
		return nil, err
	}
	b, err := s.request(ctx, "https://graphql.anilist.co", payload)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Data struct {
			Media *struct {
				SiteURL     string `json:"siteUrl"`
				SeasonYear  int    `json:"seasonYear"`
				Episodes    int    `json:"episodes"`
				Description string `json:"description"`
				Title       struct {
					Native, Romaji, English string
				} `json:"title"`
				Studios struct {
					Nodes []struct{ Name string } `json:"nodes"`
				} `json:"studios"`
				Characters struct {
					Edges []struct {
						Role string `json:"role"`
						Node struct {
							Name        struct{ Full, Native string } `json:"name"`
							Description string                        `json:"description"`
						} `json:"node"`
						VoiceActors []struct {
							Name struct{ Full, Native string } `json:"name"`
						} `json:"voiceActors"`
					} `json:"edges"`
				} `json:"characters"`
			} `json:"Media"`
		} `json:"data"`
	}
	if err := json.Unmarshal(b, &resp); err != nil || resp.Data.Media == nil {
		return nil, err
	}
	m := resp.Data.Media
	href := sourceURL(m.SiteURL, "anilist.co")
	if href == "" {
		return nil, nil
	}
	var parts []string
	if names := strings.Join(compactStrings(m.Title.Native, m.Title.English, m.Title.Romaji), " / "); names != "" {
		parts = append(parts, "作品名："+names)
	}
	if m.SeasonYear > 0 {
		parts = append(parts, "年份："+strconv.Itoa(m.SeasonYear))
	}
	if m.Episodes > 0 {
		parts = append(parts, "话数："+strconv.Itoa(m.Episodes))
	}
	if len(m.Studios.Nodes) > 0 && m.Studios.Nodes[0].Name != "" {
		parts = append(parts, "动画制作："+m.Studios.Nodes[0].Name)
	}
	if desc := stripHTML(m.Description); desc != "" {
		parts = append(parts, "简介："+compact(desc, 360))
	}
	var castLines []string
	for _, edge := range m.Characters.Edges {
		name := strings.TrimSpace(edge.Node.Name.Native)
		if name == "" {
			name = strings.TrimSpace(edge.Node.Name.Full)
		}
		if name == "" {
			continue
		}
		entry := name
		if len(edge.VoiceActors) > 0 {
			va := strings.TrimSpace(edge.VoiceActors[0].Name.Native)
			if va == "" {
				va = strings.TrimSpace(edge.VoiceActors[0].Name.Full)
			}
			if va != "" {
				entry += "（配音：" + va + "）"
			}
		}
		castLines = append(castLines, entry)
		if len(castLines) == 6 {
			break
		}
	}
	if len(castLines) > 0 {
		parts = append(parts, "主要角色："+strings.Join(castLines, "、"))
	}
	if len(parts) == 0 {
		return nil, nil
	}
	return []Card{s.card(s.title+" · AniList", strings.Join(parts, "；"), href, "AniList")}, nil
}

func compactStrings(values ...string) []string {
	var out []string
	seen := map[string]bool{}
	for _, v := range values {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

// Apply this at the result boundary as well as before recording a receipt.
// Query-bearing thumbnails may be signed or carry tracking tokens.
func sanitizeWebCard(card Card) Card {
	if card.Kind != "web" {
		return card
	}
	card.Title = webPlainText(card.Title, 240)
	card.Text = webPlainText(card.Text, 1000)
	card.Source = webPlainText(card.Source, 150)
	u, err := url.Parse(card.Image)
	if err != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" ||
		!webImageExtension.MatchString(u.Path) || !slices.Contains([]string{"lain.bgm.tv", "upload.wikimedia.org", "bkimg.cdn.bcebos.com"}, u.Host) {
		card.Image = ""
	} else {
		card.Image = sourceURL(card.Image, u.Host)
	}
	return card
}

func webPlainText(raw string, limit int) string {
	raw = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return ' '
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, html.UnescapeString(raw))
	raw = html.UnescapeString(raw)
	raw = htmlBlockNoise.ReplaceAllString(raw, " ")
	raw = webUnclosedBlock.ReplaceAllString(raw, " ")
	raw = htmlTag.ReplaceAllString(raw, " ")
	// Unclosed executable blocks and residual markup are not text excerpts.
	if strings.ContainsAny(raw, "<>") {
		return ""
	}
	return compact(raw, limit)
}

type visiblePerson struct {
	Slug, Name               string
	original, chapter, scene string
}

func nameParts(name string) []string {
	short, _, ok := strings.Cut(name, "·")
	if ok {
		return []string{strings.TrimSpace(name), strings.TrimSpace(short)}
	}
	return []string{strings.TrimSpace(name)}
}

func nameSuffix(full, short string) bool {
	if !strings.HasSuffix(full, short) || full == short || utf8.RuneCountInString(short) < 2 {
		return false
	}
	for _, r := range short {
		if !unicode.Is(unicode.Han, r) {
			return false
		}
	}
	prefix := strings.TrimSuffix(full, short)
	return utf8.RuneCountInString(prefix) <= 3 && !strings.ContainsFunc(prefix, func(r rune) bool { return !unicode.Is(unicode.Han, r) })
}

func castNameMatch(a, b string) int {
	rank := 0
	for _, left := range nameParts(a) {
		for _, right := range nameParts(b) {
			if left != "" && strings.EqualFold(left, right) {
				return 2
			}
			if nameSuffix(left, right) || nameSuffix(right, left) {
				rank = 1
			}
		}
	}
	return rank
}

func namedPeople(people []visiblePerson, text string) map[string]bool {
	chosen, _ := matchNamedPeople(people, text)
	return chosen
}

func matchNamedPeople(people []visiblePerson, text string) (map[string]bool, bool) {
	aliases := map[string]string{}
	add := func(name, slug string) {
		if utf8.RuneCountInString(name) < 2 {
			return
		}
		name = strings.ToLower(name)
		if old, found := aliases[name]; found && old != slug {
			aliases[name] = ""
		} else {
			aliases[name] = slug
		}
	}
	for _, person := range people {
		add(person.Slug, person.Slug)
		for _, name := range append(nameParts(person.Name), nameParts(person.original)...) {
			add(name, person.Slug)
			for i := range name {
				if i > 0 && nameSuffix(name, name[i:]) {
					add(name[i:], person.Slug)
				}
			}
		}
	}

	// A full name in the text takes priority over inferred shorter aliases
	// contained in that same name.
	var matched []string
	for name := range aliases {
		if mentionsName(text, name) {
			matched = append(matched, name)
		}
	}
	result := map[string]bool{}
	ambiguous := false
	for _, name := range matched {
		if slices.ContainsFunc(matched, func(other string) bool { return len(other) > len(name) && mentionsName(other, name) }) {
			continue
		}
		if slug := aliases[name]; slug != "" {
			result[slug] = true
		} else {
			ambiguous = true
		}
	}
	return result, ambiguous
}

func asciiWord(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b == '_'
}

func mentionsName(text, name string) bool {
	text, name = strings.ToLower(text), strings.ToLower(name)
	if name == "" {
		return false
	}
	if !asciiWord(name[0]) {
		return strings.Contains(text, name)
	}
	for offset := 0; offset < len(text); {
		start := strings.Index(text[offset:], name)
		if start < 0 {
			break
		}
		start += offset
		end := start + len(name)
		if (start == 0 || !asciiWord(text[start-1])) && (end == len(text) || !asciiWord(text[end])) {
			return true
		}
		offset = start + 1
	}
	return false
}
