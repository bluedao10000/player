package exploration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	core "folio.local/agent/exploration"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/companion"
	"anime-agent/api/internal/service/companion"
)

var episodeNumber = regexp.MustCompile(`第\s*([0-9０-９一二三四五六七八九十百零〇两]+)\s*[集话話]|(?i:\b(?:ep\.?|episode)\s*([0-9]+)\b)`)

func parseEpisodeNumber(text string) int {
	text = strings.Map(func(r rune) rune {
		if r >= '０' && r <= '９' {
			return r - '０' + '0'
		}
		return r
	}, text)
	if n, err := strconv.Atoi(text); err == nil {
		return n
	}
	var total, digit int
	for _, r := range text {
		switch r {
		case '百', '十':
			if digit == 0 {
				digit = 1
			}
			unit := 10
			if r == '百' {
				unit = 100
			}
			total += unit * digit
			digit = 0
		case '两':
			digit = 2
		case '〇':
			digit = 0
		default:
			index := slices.Index([]rune("零一二三四五六七八九"), r)
			if index < 0 {
				return 0
			}
			digit = digit*10 + index
		}
	}
	return total + digit
}

func selectEpisodes(question string, position Position, members []companion.Member, packs []companion.EpisodePack, base *companion.Base) []string {
	selected := []string{}
	add := func(chapter string) {
		if chapter != "" && !slices.Contains(selected, chapter) && len(selected) < 4 {
			selected = append(selected, chapter)
		}
	}
	if position.Kind != "work" {
		add(position.Chapter)
	}
	numbers := map[int]bool{}
	for _, match := range episodeNumber.FindAllStringSubmatch(question, -1) {
		n := parseEpisodeNumber(match[1] + match[2])
		numbers[n] = true
	}
	// Resolve relative references from the actual chapter, even across gaps in episode numbering.
	current := slices.IndexFunc(members, func(m companion.Member) bool { return m.Chapter == position.Chapter })
	relative := map[int]bool{}
	if current >= 0 && position.Kind != "work" {
		if strings.Contains(question, "上一集") || strings.Contains(question, "上集") {
			relative[current-1] = true
		}
		if strings.Contains(question, "下一集") || strings.Contains(question, "下集") {
			relative[current+1] = true
		}
	}
	explicit := false
	for i, m := range members {
		if m.Episode != nil && numbers[*m.Episode] || relative[i] ||
			lengthMatch(question, m.Title) || lengthMatch(question, m.Chapter) {
			add(m.Chapter)
			explicit = true
		}
	}
	hits := map[string]int{}
	find := func(text string, values []string) int {
		count := 0
		for _, t := range values {
			if lengthMatch(text, t) {
				count++
			}
		}
		return count
	}
	for _, p := range packs {
		hits[p.Chapter] = find(question, p.EpisodeData.SearchTags) + find(question, p.EpisodeData.Entities)
		if base == nil {
			continue
		}
		for _, c := range base.Characters {
			aliases := append(append([]string{c.Name}, c.Aliases...), c.PairNames...)
			if !slices.Contains(p.EpisodeData.Entities, c.ID) && !slices.Contains(p.EpisodeData.Entities, c.Name) {
				continue
			}
			hits[p.Chapter] += find(question, aliases)
		}
	}
	ranked := slices.Clone(members)
	slices.SortStableFunc(ranked, func(a, b companion.Member) int { return hits[b.Chapter] - hits[a.Chapter] })
	if position.Kind != "work" && !explicit {
		// A normal chapter question keeps the current episode whole. A strong
		// episode tag or cast match can supply a second episode for comparison.
		if len(ranked) > 0 && hits[ranked[0].Chapter] > 0 && ranked[0].Chapter != position.Chapter {
			add(ranked[0].Chapter)
		}
		return selected
	}
	for _, m := range ranked {
		if hits[m.Chapter] > 0 {
			add(m.Chapter)
		}
	}
	if base != nil {
		for _, slug := range base.HighlightEpisodes {
			if slices.ContainsFunc(members, func(m companion.Member) bool { return m.Chapter == slug }) {
				add(slug)
			}
		}
	}
	for _, m := range members {
		if len(selected) < 2 {
			add(m.Chapter)
		}
	}
	return selected
}

func lengthMatch(text, value string) bool {
	value = strings.TrimSpace(value)
	return utf8.RuneCountInString(value) >= 2 && strings.Contains(strings.ToLower(text), strings.ToLower(value))
}

func evidenceTitle(slug, title string) string {
	title = strings.TrimSpace(title)
	if title == "" || title == slug {
		return "回看这一段"
	}
	return title
}

func readerChapterHref(work, chapter string) string {
	return "/work/" + work + "/chapter/" + chapter
}

func safeLink(href string) string {
	u, err := url.Parse(href)
	if err != nil || u.User != nil || strings.ContainsAny(href, "\\<>\r\n\t") {
		return ""
	}
	if u.Scheme == "https" && u.Hostname() != "" || u.Scheme == "" && u.Host == "" && strings.HasPrefix(href, "/") && !strings.HasPrefix(href, "//") {
		return href
	}
	return ""
}

// ReadContext reads the frozen pack generation and public pages from one publication snapshot.
func ReadContext(ctx context.Context, db companion.Queryer, scope FrozenScope, setID *int64, position Position, question string, history []core.HistoryEntry, consent bool) (Context, error) {
	c := Context{Position: position, PackMiss: setID == nil}
	if err := db.QueryRow(ctx, q.ReaderWorld, scope.Work, scope.Version).Scan(&c.Title, &c.Edition, &c.Intro); err != nil {
		return c, err
	}
	members, err := companion.Members(ctx, db, scope.Version)
	if err != nil {
		return c, err
	}
	var manifest companion.Manifest
	var packs []companion.EpisodePack
	if setID != nil {
		var digest string
		var base companion.Base
		if err = db.QueryRow(ctx, q.PackSet, *setID, scope.Version).Scan(&digest, &manifest, &base); err != nil {
			return c, err
		}
		c.Base = &base
		packs, err = companion.Episodes(ctx, db, *setID)
		if err != nil {
			return c, err
		}
	}
	members = core.VisibleMembers(members, position)
	c.Visibility = core.NewVisibility(members, packs, manifest.Sources, position, question, history, consent)
	c.History = slices.DeleteFunc(slices.Clone(history), func(h core.HistoryEntry) bool {
		return core.ExplicitReveal(h.Question) || !c.Visibility.Text(h.Question) || !c.Visibility.Text(h.Answer)
	})
	if !c.Visibility.Text(c.Intro) {
		c.Intro = ""
	}
	if c.Base != nil {
		raw, err := c.Visibility.Project(c.Base, manifest.Sources)
		if err != nil {
			return c, err
		}
		c.Base = &companion.Base{}
		if err := json.Unmarshal(raw, c.Base); err != nil {
			return c, err
		}
	}
	for i := range packs {
		p := &packs[i]
		if !c.Visibility.Summary(p.Chapter, p.EpisodeData.Summary) {
			p.EpisodeData.Summary = ""
		}
		body, err := c.Visibility.Project(p.EpisodeData.Body, manifest.Sources)
		if err != nil {
			return c, err
		}
		p.EpisodeData.Body = companion.EpisodeBody{}
		if err := json.Unmarshal(body, &p.EpisodeData.Body); err != nil {
			return c, err
		}
	}
	byChapter := map[string]companion.EpisodePack{}
	for _, p := range packs {
		byChapter[p.Chapter] = p
	}
	titles := make(map[string]string, len(members))
	for i, m := range members {
		if c.Visibility.Summary(m.Chapter, m.Title) {
			titles[m.Chapter] = m.Title
		}
		summary := byChapter[m.Chapter].EpisodeData.Summary
		if summary == "" {
			var card struct{ Intro, Title string }
			_ = json.Unmarshal(m.Card, &card)
			if c.Visibility.Summary(m.Chapter, card.Intro) {
				summary = card.Intro
			}
		}
		relevant := position.Kind == "work" || i > 0 && members[i-1].Chapter == position.Chapter ||
			i+1 < len(members) && members[i+1].Chapter == position.Chapter
		if relevant {
			limit := 180
			if len(members) > 50 {
				limit = max(20, min(90, 10000/len(members)))
			}
			c.Index = append(c.Index, EpisodeIndex{Chapter: m.Chapter, Episode: m.Episode, Title: m.Title, Summary: compact(summary, limit)})
		}
	}
	retrieval := core.RetrievalQuestion(question, c.History)
	selected := selectEpisodes(retrieval, position, members, packs, c.Base)
	selectedRefs := map[string]bool{}
	var rawChapters []string
	for _, slug := range selected {
		if p, ok := byChapter[slug]; ok {
			c.Episodes = append(c.Episodes, p)
			collectSourceRefs(p.EpisodeData.Body, selectedRefs)
		} else {
			c.PackMiss = true
		}
		rawChapters = append(rawChapters, slug)
	}
	if c.Base != nil {
		collectSourceRefs(c.Base, selectedRefs)
	}
	chapters, err := companion.Chapters(ctx, db, scope.Work, scope.Version, rawChapters)
	if err != nil {
		return c, err
	}
	anchors := map[[2]string]string{}
	hrefs := map[string]string{}
	sceneBlocks := map[[2]string]string{}
	for _, ch := range chapters {
		hrefs[ch.Slug] = readerChapterHref(scope.Work, ch.Slug)
		for _, passage := range ch.Passages() {
			if !c.Visibility.Passage(ch.Slug, passage.Key, passage.Text) {
				continue
			}
			anchor := "reading-" + passage.Key
			if len(passage.Anchors) > 0 {
				anchor = passage.Anchors[0]
			}
			anchors[[2]string{ch.Slug, passage.Key}] = anchor
			for _, marker := range passage.Anchors {
				if scene, ok := strings.CutPrefix(marker, "passage-"); ok {
					sceneBlocks[[2]string{ch.Slug, scene}] = passage.Key
				}
			}
		}
	}
	keys := make([]string, 0, len(selectedRefs))
	for ref := range selectedRefs {
		keys = append(keys, ref)
	}
	slices.Sort(keys)
	for _, ref := range keys {
		source, ok := manifest.Sources[ref]
		if !ok || !c.Visibility.Source(ref, source) {
			continue
		}
		id := fmt.Sprintf("%s/%d/source/%s", scope.Work, scope.Version, ref)
		href := safeLink(source.URL)
		title, kind := c.Title, "source"
		evidenceIDs := []string{}
		if strings.HasPrefix(href, "https://") {
			kind = "web"
		}
		if source.Chapter != "" && source.Edition == fmt.Sprintf("%s@%d", scope.Work, scope.Version) {
			block := source.Block
			if block == "" {
				block = sceneBlocks[[2]string{source.Chapter, source.Scene}]
			}
			anchor := anchors[[2]string{source.Chapter, block}]
			if anchor == "" {
				continue
			}
			prefix := fmt.Sprintf("%s/%d/%s/", scope.Work, scope.Version, source.Chapter)
			id = prefix + "evidence/companion-" + ref
			evidenceIDs = append(evidenceIDs, prefix+"evidence/"+block)
			href = hrefs[source.Chapter] + "#" + anchor
			kind = "evidence"
			title = evidenceTitle(source.Chapter, titles[source.Chapter])
		}
		if href != "" {
			c.AddReference(ref, Card{ID: id, Kind: kind, EvidenceIDs: evidenceIDs, Title: title, Text: compact(source.Text, 350), Href: href, Source: source.Edition, Subject: source.Person, RetrievedAt: source.RetrievedAt})
		}
	}
	var candidates []rankedPassage
	for _, ch := range chapters {
		if ch.Slug == position.Chapter && position.Scene != "" {
			for _, raw := range append(slices.Clone(ch.SceneMaterial), ch.Scenes...) {
				var scene struct{ Slug string }
				if json.Unmarshal(raw, &scene) == nil && scene.Slug == position.Scene && c.Visibility.Scene(ch.Slug, scene.Slug) && c.Visibility.Text(string(raw)) {
					c.Focus = raw
					break
				}
			}
		}
		for _, p := range ch.Passages() {
			anchor := anchors[[2]string{ch.Slug, p.Key}]
			if anchor == "" {
				continue
			}
			card := Card{ID: fmt.Sprintf("%s/%d/%s/evidence/%s", scope.Work, scope.Version, ch.Slug, p.Key),
				Kind: "evidence", Title: evidenceTitle(ch.Slug, titles[ch.Slug]), Text: p.Text, Href: safeLink(hrefs[ch.Slug] + "#" + anchor), Source: c.Edition}
			score := core.PassageScore(question, retrieval, p.Text)
			if ch.Slug == position.Chapter {
				score += 4
				if anchor == position.Anchor || p.Key == position.Anchor || position.Scene != "" && slices.Contains(p.Anchors, "passage-"+position.Scene) {
					score += 10000
				}
			}
			candidates = append(candidates, rankedPassage{card, score})
		}
	}
	addPassages(&c, candidates)
	return c, nil
}

type rankedPassage struct {
	card  Card
	score int
}

func AddGuidePassages(c *Context, members []FrozenMember, history []HistoryEntry, question string, passages []Card) {
	c.Visibility = core.NewVisibility(members, nil, nil, c.Position, question, history, false)
	c.History = slices.DeleteFunc(slices.Clone(history), func(h HistoryEntry) bool {
		return core.ExplicitReveal(h.Question) || !c.Visibility.Text(h.Question) || !c.Visibility.Text(h.Answer)
	})
	retrieval := core.RetrievalQuestion(question, c.History)
	var candidates []rankedPassage
	for _, card := range passages {
		if c.Visibility.Text(card.Text) {
			candidates = append(candidates, rankedPassage{card, core.PassageScore(question, retrieval, card.Text)})
		}
	}
	addPassages(c, candidates)
}

func addPassages(c *Context, candidates []rankedPassage) {
	slices.SortStableFunc(candidates, func(a, b rankedPassage) int { return b.score - a.score })
	budget := 4096
	for _, candidate := range candidates {
		if budget <= 0 || len(c.Passages) == 12 {
			c.OmittedPassages++
			continue
		}
		card := candidate.card
		card.Text = compact(card.Text, min(1000, budget))
		budget -= len([]rune(card.Text))
		c.Passages = append(c.Passages, c.AddReference("", card))
	}
}

func collectSourceRefs(value any, refs map[string]bool) {
	raw, _ := json.Marshal(value)
	var data any
	_ = json.Unmarshal(raw, &data)
	var visit func(any)
	visit = func(value any) {
		switch v := value.(type) {
		case []any:
			for _, item := range v {
				visit(item)
			}
		case map[string]any:
			for k, item := range v {
				if id, ok := item.(string); ok && (k == "scene_ref" || k == "portrait_ref") {
					refs[id] = true
				}
				if list, ok := item.([]any); ok && k == "source_refs" {
					for _, ref := range list {
						if id, ok := ref.(string); ok {
							refs[id] = true
						}
					}
				} else {
					visit(item)
				}
			}
		}
	}
	visit(data)
}

var ErrScopeChanged = errors.New("exploration publication changed")

func compact(s string, limit int) string {
	r := []rune(strings.Join(strings.Fields(s), " "))
	if len(r) > limit {
		return strings.TrimSpace(string(r[:limit-1])) + "…"
	}
	return string(r)
}
