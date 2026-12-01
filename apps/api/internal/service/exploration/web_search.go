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
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

const maxSearchResponse = 1 << 20

var (
	searchSlots = make(chan struct{}, 6)
	searchHTTP  = &http.Client{
		Timeout:       8 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	highlight         = regexp.MustCompile(`</?span(?: [^>]{0,80})?>`)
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
	if len(cards) == 0 && failed > 0 {
		return nil, errors.New("web search sources unavailable")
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
	lines := []string{}
	image := ""
	for _, person := range cast {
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
		if strings.Contains(s.query, person.Name) {
			lines = []string{line}
			image = sourceURL(person.Images.Medium, "lain.bgm.tv")
			break
		}
		if len(lines) < 14 {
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
