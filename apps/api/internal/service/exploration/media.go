package exploration

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/exploration"
	"github.com/jackc/pgx/v5"
)

type FrozenMember struct {
	Chapter      string `json:"chapter"`
	Episode      int    `json:"episode"`
	AcceptanceID *int64 `json:"acceptanceId"`
}

type FrozenScope struct {
	Work, EffectiveChapter, EffectiveScene, ReadingAnchor, StorySnapshot, Question string
	Version                                                                        int64
	AllowSpoilers                                                                  bool
	Members                                                                        []FrozenMember
}

func (s FrozenScope) positionArgs(futureScan bool) []any {
	members, _ := json.Marshal(append([]FrozenMember{}, s.Members...))
	anchor := s.ReadingAnchor
	if s.AllowSpoilers {
		anchor = ""
	}
	return []any{s.Work, s.Version, s.EffectiveChapter, s.EffectiveScene, anchor,
		s.EffectiveScene == "" && CompanionOpening(s.Question), members, s.AllowSpoilers, futureScan}
}

type MediaPerson struct {
	Slug     string `json:"slug"`
	Name     string `json:"name"`
	Portrait string `json:"portrait"`
	Href     string `json:"href"`
}

type ExplorationMedia struct {
	ID             string        `json:"id"`
	Kind           string        `json:"kind"`
	AfterParagraph int           `json:"afterParagraph"`
	CardIDs        []string      `json:"cardIds"`
	Person         *MediaPerson  `json:"person,omitempty"`
	Line           string        `json:"line,omitempty"`
	People         []MediaPerson `json:"people,omitempty"`
	Origin         string        `json:"origin,omitempty"`
	Image          string        `json:"image,omitempty"`
	Chapter        string        `json:"chapter,omitempty"`
	Scene          string        `json:"scene,omitempty"`
	Block          string        `json:"block,omitempty"`
	Href           string        `json:"href,omitempty"`
	Caption        string        `json:"caption,omitempty"`
	Credit         string        `json:"credit,omitempty"`
}

type mediaStill struct {
	chapter, scene, block, place, label, image, referenceBlock string
	episode, priority                                          int
	partial                                                    bool
}

type visiblePerson struct {
	MediaPerson
	original, chapter, scene string
}

func visiblePeople(ctx context.Context, tx pgx.Tx, scope FrozenScope) ([]visiblePerson, error) {
	rows, err := tx.Query(ctx, q.FrozenPositions+q.VisiblePeople, scope.positionArgs(false)...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (p visiblePerson, err error) {
		err = row.Scan(&p.Slug, &p.Name, &p.original, &p.Portrait, &p.Href, &p.chapter, &p.scene)
		return
	})
}

type CharacterName struct {
	Name, Original, Slug string
}

// VisibleCharacterNames is used to authorize public cast credits without
// reading full-series biographies or exposing them in a tool receipt.
func VisibleCharacterNames(ctx context.Context, tx pgx.Tx, scope FrozenScope, question string) ([]CharacterName, error) {
	people, err := visiblePeople(ctx, tx, scope)
	if err != nil {
		return nil, err
	}
	return characterNames(people, namedPeople(people, question)), nil
}

// A nil filter returns all distinct visible characters.
func characterNames(people []visiblePerson, matched map[string]bool) []CharacterName {
	var names []CharacterName
	for _, person := range people {
		name := CharacterName{person.Name, person.original, person.Slug}
		if (matched == nil || matched[person.Slug]) && !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	return names
}

func resolveCharacterNames(people []CharacterName, text string) []CharacterName {
	roster := make([]visiblePerson, 0, len(people))
	for _, person := range people {
		roster = append(roster, visiblePerson{MediaPerson: MediaPerson{Slug: person.Slug, Name: person.Name}, original: person.Original})
	}
	return characterNames(roster, namedPeople(roster, text))
}

func mentionsCharacter(text string, person CharacterName) bool {
	return slices.ContainsFunc(append(nameParts(person.Name), person.Original, person.Slug), func(name string) bool {
		if mentionsName(text, name) {
			return true
		}
		for i := range name {
			if i > 0 && nameSuffix(name, name[i:]) && mentionsName(text, name[i:]) {
				return true
			}
		}
		return false
	})
}

// Cast aliases may be a published display name, original name, or a
// Chinese given name. Prefer exact matches and require a unique suffix.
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

type mediaLocator struct{ chapter, scene, block string }

func cardLocations(scope FrozenScope, card Card) []mediaLocator {
	if card.Kind == "web" {
		return nil
	}
	prefix := fmt.Sprintf("%s/%d/", scope.Work, scope.Version)
	var locations []mediaLocator
	for _, id := range append([]string{card.ID}, card.EvidenceIDs...) {
		path, ok := strings.CutPrefix(id, prefix)
		if !ok {
			continue
		}
		chapter, key, _ := strings.Cut(path, "/")
		loc := mediaLocator{chapter: chapter}
		switch {
		case strings.HasPrefix(key, "evidence/block/"):
			loc.block = strings.TrimPrefix(key, "evidence/block/")
		case strings.HasPrefix(key, "evidence/"):
			loc.block = strings.TrimPrefix(key, "evidence/")
		case strings.HasPrefix(key, "scene/"):
			loc.scene = strings.TrimPrefix(key, "scene/")
		case strings.HasPrefix(key, "relation/"):
			loc.scene, _, _ = strings.Cut(strings.TrimPrefix(key, "relation/"), "/")
		default:
			continue
		}
		if !slices.Contains(locations, loc) {
			locations = append(locations, loc)
		}
	}
	// A verified passage may use a scene anchor instead of its passage key.
	// The href belongs to the first passage in an assertion receipt.
	if len(locations) > 0 {
		if href, err := url.Parse(card.Href); err == nil {
			loc := &locations[0]
			switch {
			case strings.HasPrefix(href.Fragment, "passage-"):
				loc.scene = strings.TrimPrefix(href.Fragment, "passage-")
			case strings.HasPrefix(href.Fragment, "reading-"):
				loc.block = strings.TrimPrefix(href.Fragment, "reading-")
			case strings.HasPrefix(href.Path, "/work/"+scope.Work+"/scene/"):
				loc.scene = strings.TrimPrefix(href.Path, "/work/"+scope.Work+"/scene/")
			}
		}
	}
	return locations
}

var assetReference = regexp.MustCompile(`^[a-zA-Z0-9_./~-]+$`)
var localMediaLink = regexp.MustCompile(`^/work/[a-z0-9-]+/(chapter|scene)/[a-z0-9-]+(?:#[a-zA-Z0-9_-]+)?$`)
var localPersonLink = regexp.MustCompile(`^/(?:work/[a-z0-9-]+/)?character/[a-z0-9-]+$`)

func mediaImage(raw string) string {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || raw == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	if u.Scheme == "" && u.Host == "" && assetReference.MatchString(raw) && !strings.Contains(raw, "..") {
		return raw
	}
	if u.Scheme == "https" && u.Hostname() != "" && u.Path != "" {
		return raw
	}
	return ""
}

func mediaImageKey(raw string) string {
	u, _ := url.Parse(raw)
	if u.Host == "" {
		return strings.TrimPrefix(raw, "/")
	}
	return strings.ToLower(u.Host) + u.Path
}

func mediaID(version int64, kind, locator string) string {
	digest := sha256.Sum256([]byte(fmt.Sprintf("%d/%s/%s", version, kind, locator)))
	return fmt.Sprintf("%s-%x", kind, digest[:12])
}

func (s mediaStill) project(scope FrozenScope, cardID string) ExplorationMedia {
	m := ExplorationMedia{Kind: "still", Image: mediaImage(s.image), Chapter: s.chapter,
		Scene: s.scene, Block: s.block, CardIDs: []string{cardID}, AfterParagraph: 1,
		Origin: [...]string{"", "scene", "pick", "chapter"}[s.priority]}
	m.Href = "/work/" + scope.Work + "/chapter/" + s.chapter
	if s.scene != "" {
		m.Href = "/work/" + scope.Work + "/scene/" + s.scene
	} else if s.priority == 2 {
		m.Href += "#reading-" + s.block
	}
	switch {
	case s.episode > 0:
		m.Caption = fmt.Sprintf("第 %d 集", s.episode)
	case !s.partial && mediaLabel(s.label):
		m.Caption = s.label
	default:
		m.Caption = "本章"
	}
	if mediaLabel(s.place) {
		m.Caption += " · " + s.place
	}
	if m.Image != "" && localMediaLink.MatchString(m.Href) {
		m.ID = mediaID(scope.Version, m.Kind, mediaImageKey(m.Image))
	}
	return m
}

func mediaLabel(text string) bool {
	return safeCompanionText(text) && !hasSlop(text) && len([]rune(text)) <= 45
}

func stillMatches(s mediaStill, loc mediaLocator) bool {
	if s.chapter != loc.chapter {
		return false
	}
	if s.priority == 3 {
		return true
	}
	if s.scene != "" && loc.scene != "" {
		return s.scene == loc.scene
	}
	return loc.block != "" && (s.block == loc.block || s.referenceBlock == loc.block)
}

func visibleMediaRefs(ctx context.Context, tx pgx.Tx, scope FrozenScope, refs []Card, people []visiblePerson) ([]Card, error) {
	rows, err := tx.Query(ctx, q.FrozenPositions+q.VisibleMediaPositions, scope.positionArgs(false)...)
	if err != nil {
		return nil, err
	}
	prefix := fmt.Sprintf("%s/%d/", scope.Work, scope.Version)
	visible := map[string]bool{}
	for rows.Next() {
		var chapter, key string
		if err := rows.Scan(&chapter, &key); err != nil {
			rows.Close()
			return nil, err
		}
		visible[prefix+chapter+"/"+key] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, person := range people {
		for _, kind := range []string{"character", "profile"} {
			visible[prefix+person.chapter+"/"+kind+"/"+person.Slug] = true
		}
	}
	isVisible := func(id string) bool {
		if visible[id] {
			return true
		}
		path, ok := strings.CutPrefix(id, prefix)
		chapter, key, _ := strings.Cut(path, "/")
		if !ok || !strings.HasPrefix(key, "relation/") {
			return false
		}
		scene, _, _ := strings.Cut(strings.TrimPrefix(key, "relation/"), "/")
		return visible[prefix+chapter+"/scene/"+scene]
	}
	var allowed []Card
	for _, card := range refs {
		switch {
		case card.Kind == "web":
			allowed = append(allowed, card)
		case isVisible(card.ID) && !slices.ContainsFunc(card.EvidenceIDs, func(id string) bool { return !isVisible(id) }):
			allowed = append(allowed, card)
		case card.Kind == "assertion" && strings.HasPrefix(card.ID, prefix+"assertion/") && len(card.EvidenceIDs) > 0 &&
			!slices.ContainsFunc(card.EvidenceIDs, func(id string) bool { return !isVisible(id) }):
			allowed = append(allowed, card)
		}
	}
	return allowed, nil
}

// ResolveMedia only accepts locators from the caller's verified receipt cards.
// The transaction must be the same repeatable-read snapshot that checked the
// publication and its acceptance IDs against the frozen turn.
func ResolveMedia(ctx context.Context, tx pgx.Tx, scope FrozenScope, refs []Card, subjects []string, paragraphCount int) ([]ExplorationMedia, error) {
	media := []ExplorationMedia{}
	if len(refs) == 0 {
		return media, nil
	}
	rows, err := tx.Query(ctx, q.FrozenPositions+q.MediaStills, scope.positionArgs(false)...)
	if err != nil {
		return nil, err
	}
	stills, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (s mediaStill, err error) {
		err = row.Scan(&s.chapter, &s.episode, &s.label, &s.partial, &s.scene, &s.block, &s.place, &s.image, &s.priority, &s.referenceBlock)
		return
	})
	if err != nil {
		return nil, err
	}
	people, err := visiblePeople(ctx, tx, scope)
	if err != nil {
		return nil, err
	}
	refs, err = visibleMediaRefs(ctx, tx, scope, refs, people)
	if err != nil {
		return nil, err
	}
	primary, cast := characterMedia(scope, people, refs, subjects)
	if primary.ID != "" {
		media = append(media, primary)
	}
	var selected []ExplorationMedia
	seen := map[string]bool{}
	for _, card := range refs {
		for _, loc := range cardLocations(scope, card) {
			for _, candidate := range stills {
				if !stillMatches(candidate, loc) {
					continue
				}
				item := candidate.project(scope, card.ID)
				if item.ID == "" {
					continue
				}
				if !seen[item.ID] {
					seen[item.ID] = true
					selected = append(selected, item)
				}
				break
			}
		}
	}
	media = append(media, selected[:min(2, len(selected))]...)
	if cast.ID != "" {
		media = append(media, cast)
	}
	for i := range media {
		media[i].AfterParagraph = min(i+1, 2, max(1, paragraphCount))
	}
	return media, nil
}

func characterMedia(scope FrozenScope, people []visiblePerson, refs []Card, subjects []string) (primary, secondary ExplorationMedia) {
	var named map[string]bool
	if len(subjects) > 0 {
		named = namedPeople(people, subjects[0])
		if len(named) == 0 {
			if pronounQuestion.MatchString(subjects[0]) {
				for _, subject := range subjects[1:] {
					if named = namedPeople(people, subject); len(named) > 0 {
						break
					}
				}
			} else if len(subjects) > 1 {
				named = namedPeople(people, subjects[len(subjects)-1])
			}
		}
	}
	type match struct {
		person visiblePerson
		card   Card
	}
	var matches []match
	mentioned := make([]map[string]bool, len(refs))
	for i, card := range refs {
		mentioned[i] = namedPeople(people, strings.Join([]string{card.Title, card.Text, card.Subject, card.Object}, " "))
	}
	for _, p := range people {
		if p.Portrait = mediaImage(p.Portrait); p.Portrait == "" || !mediaLabel(p.Name) ||
			!localPersonLink.MatchString(p.Href) ||
			(p.Href != "/character/"+p.Slug && p.Href != "/work/"+scope.Work+"/character/"+p.Slug) || slices.ContainsFunc(matches, func(m match) bool { return m.person.Slug == p.Slug }) {
			continue
		}
		for i, card := range refs {
			if len(named) > 0 && !named[p.Slug] {
				continue
			}
			matchesAppearance := named[p.Slug] && slices.ContainsFunc(cardLocations(scope, card), func(loc mediaLocator) bool {
				return loc.chapter == p.chapter && (p.scene == "" || loc.scene == p.scene)
			})
			metadataQuestion := card.Kind == "web" && named[p.Slug]
			if !mentioned[i][p.Slug] && !matchesAppearance && !metadataQuestion {
				continue
			}
			matches = append(matches, match{person: p, card: card})
			break
		}
	}
	if len(matches) == 1 {
		m := matches[0]
		item := ExplorationMedia{Kind: "character_card", Person: &m.person.MediaPerson, CardIDs: []string{m.card.ID}}
		for _, line := range sourceSentences(m.card.Text) {
			mentioned := slices.ContainsFunc(nameParts(m.person.Name), func(name string) bool { return mentionsName(line, name) })
			if name, credit, ok := splitVoicedCredit(line); m.card.Kind == "web" && ok && max(castNameMatch(name, m.person.Name), castNameMatch(name, m.person.original)) > 0 {
				line, mentioned = "配音："+credit, true
			}
			if line, ok := scrubCompanion("", line); ok && mentioned && utf8.RuneCountInString(line) <= 56 {
				item.Line = line
				break
			}
		}
		item.ID = mediaID(scope.Version, item.Kind, m.person.Slug)
		if named[m.person.Slug] {
			return item, secondary
		}
		return primary, item
	}
	if len(matches) >= 2 {
		item := ExplorationMedia{Kind: "cast_strip"}
		var slugs []string
		for _, m := range matches[:min(4, len(matches))] {
			item.People = append(item.People, m.person.MediaPerson)
			slugs = append(slugs, m.person.Slug)
			if !slices.Contains(item.CardIDs, m.card.ID) {
				item.CardIDs = append(item.CardIDs, m.card.ID)
			}
		}
		item.ID = mediaID(scope.Version, item.Kind, strings.Join(slugs, "/"))
		return primary, item
	}
	return primary, secondary
}
