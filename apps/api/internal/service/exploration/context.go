package exploration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/companion"
	"anime-agent/api/internal/service/companion"
)

type Position struct {
	Kind    string `json:"kind"`
	Chapter string `json:"chapter"`
	Scene   string `json:"scene"`
	Anchor  string `json:"reading_anchor"`
}
type EpisodeIndex struct {
	Chapter string `json:"chapter"`
	Episode *int   `json:"episode,omitempty"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
}
type Context struct {
	Title           string                  `json:"title"`
	Edition         string                  `json:"edition"`
	Intro           string                  `json:"intro"`
	Position        Position                `json:"position"`
	Base            *companion.Base         `json:"base,omitempty"`
	Index           []EpisodeIndex          `json:"episode_index,omitempty"`
	Episodes        []companion.EpisodePack `json:"episode_packs,omitempty"`
	Focus           json.RawMessage         `json:"focused_scene,omitempty"`
	Passages        []Reference             `json:"public_passages,omitempty"`
	Sources         []Reference             `json:"references,omitempty"`
	History         []HistoryEntry          `json:"history,omitempty"`
	PackMiss        bool                    `json:"pack_miss"`
	OmittedPassages int                     `json:"omitted_passages,omitempty"`
}
type Reference struct {
	Ref      string `json:"source_ref,omitempty"`
	Citation string `json:"citation"`
	Card     Card   `json:"material"`
}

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

func (c *Context) reference(ref string, card Card) Reference {
	for _, r := range c.Sources {
		if r.Card.ID == card.ID && r.Ref == ref {
			return r
		}
	}
	r := Reference{Ref: ref, Citation: fmt.Sprintf("c%d", len(c.Sources)+1), Card: card}
	c.Sources = append(c.Sources, r)
	return r
}

func readerChapterHref(work, chapter string, raw json.RawMessage) string {
	var card struct{ Href string }
	_ = json.Unmarshal(raw, &card)
	if card.Href == "/story/"+chapter {
		return card.Href
	}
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
func ReadContext(ctx context.Context, db companion.Queryer, scope FrozenScope, setID *int64, position Position, question string) (Context, error) {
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
	byChapter := map[string]companion.EpisodePack{}
	for _, p := range packs {
		byChapter[p.Chapter] = p
	}
	for i, m := range members {
		summary := byChapter[m.Chapter].EpisodeData.Summary
		if summary == "" {
			var card struct{ Intro, Title string }
			_ = json.Unmarshal(m.Card, &card)
			summary = card.Intro
		}
		relevant := position.Kind == "work" || i > 0 && members[i-1].Chapter == position.Chapter ||
			i+1 < len(members) && members[i+1].Chapter == position.Chapter
		if relevant {
			limit := 180
			if len(members) > 50 {
				limit = max(20, min(90, 10000/len(members)))
			}
			c.Index = append(c.Index, EpisodeIndex{m.Chapter, m.Episode, m.Title, compact(summary, limit)})
		}
	}
	selected := selectEpisodes(question, position, members, packs, c.Base)
	selectedRefs := map[string]bool{}
	var rawChapters []string
	for _, slug := range selected {
		if p, ok := byChapter[slug]; ok {
			c.Episodes = append(c.Episodes, p)
			collectSourceRefs(p.EpisodeData.Body, selectedRefs)
		} else {
			c.PackMiss = true
		}
		if position.Kind != "work" && slug == position.Chapter || byChapter[slug].Chapter == "" {
			rawChapters = append(rawChapters, slug)
		}
	}
	if c.Base != nil {
		collectSourceRefs(c.Base, selectedRefs)
	}
	keys := make([]string, 0, len(selectedRefs))
	for ref := range selectedRefs {
		keys = append(keys, ref)
	}
	slices.Sort(keys)
	for _, ref := range keys {
		source, ok := manifest.Sources[ref]
		if !ok {
			continue
		}
		id := fmt.Sprintf("%s/%d/source/%s", scope.Work, scope.Version, ref)
		href := safeLink(source.URL)
		title, kind := c.Title, "source"
		evidenceIDs := []string{}
		if strings.HasPrefix(href, "https://") {
			kind = "web"
		}
		member := slices.IndexFunc(members, func(m companion.Member) bool { return m.Chapter == source.Chapter })
		if kind != "web" && member >= 0 && source.Edition == fmt.Sprintf("%s@%d", scope.Work, scope.Version) {
			prefix := fmt.Sprintf("%s/%d/%s/", scope.Work, scope.Version, source.Chapter)
			id = prefix + "evidence/companion-" + ref
			href = readerChapterHref(scope.Work, source.Chapter, members[member].Card)
			if mediaBlock.MatchString(source.Block) {
				evidenceIDs = append(evidenceIDs, prefix+"evidence/block/"+source.Block)
				href += "#reading-" + source.Block
			}
			if mediaSlug.MatchString(source.Scene) {
				evidenceIDs = append(evidenceIDs, prefix+"scene/"+source.Scene)
				href = "/work/" + scope.Work + "/scene/" + source.Scene
			}
			kind = "evidence"
		}
		if href != "" {
			c.reference(ref, Card{ID: id, Kind: kind, EvidenceIDs: evidenceIDs, Title: title, Text: compact(source.Text, 350), Href: href, Source: source.Edition, Subject: source.Person, RetrievedAt: source.RetrievedAt})
		}
	}
	chapters, err := companion.Chapters(ctx, db, scope.Work, scope.Version, rawChapters)
	if err != nil {
		return c, err
	}
	budget := 6400
	for _, ch := range chapters {
		if ch.Slug == position.Chapter && position.Scene != "" {
			for _, raw := range append(slices.Clone(ch.SceneMaterial), ch.Scenes...) {
				var scene struct{ Slug string }
				if json.Unmarshal(raw, &scene) == nil && scene.Slug == position.Scene {
					c.Focus = raw
					break
				}
			}
		}
		for _, p := range ch.Passages() {
			focus := ch.Slug == position.Chapter && position.Scene != "" && slices.Contains(p.Anchors, "passage-"+position.Scene)
			if !focus && len([]rune(p.Text)) > budget {
				c.OmittedPassages++
				continue
			}
			budget -= len([]rune(p.Text))
			anchor := "reading-" + p.Key
			if len(p.Anchors) > 0 {
				anchor = p.Anchors[0]
			}
			card := Card{ID: fmt.Sprintf("%s/%d/%s/evidence/%s", scope.Work, scope.Version, ch.Slug, p.Key),
				Kind: "evidence", Title: ch.Slug, Text: p.Text, Href: safeLink(readerChapterHref(scope.Work, ch.Slug, ch.Card) + "#" + anchor), Source: c.Edition}
			ref := c.reference("", card)
			c.Passages = append(c.Passages, ref)
		}
	}
	return c, nil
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
