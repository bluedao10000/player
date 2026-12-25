package exploration

import (
	"context"
	"crypto/sha256"
	"fmt"
	q "folio.local/apps/api/global/internal/repository/queries/exploration"
	"folio.local/apps/api/global/internal/service/companion"
	"github.com/jackc/pgx/v5"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

type FrozenMember = companion.Member
type FrozenScope struct {
	Work    string
	Version int64
	Members []FrozenMember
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
	case mediaLabel(s.label):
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
	return strings.TrimSpace(text) != "" && len([]rune(text)) <= 45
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

// ResolveMedia resolves only published assets in the bound cards' chapter or character.
func ResolveMedia(ctx context.Context, db companion.Queryer, scope FrozenScope, refs []Card, paragraph int) ([]ExplorationMedia, error) {
	var chapters, persons []string
	for _, card := range refs {
		for _, loc := range cardLocations(scope, card) {
			if !slices.Contains(chapters, loc.chapter) {
				chapters = append(chapters, loc.chapter)
			}
		}
		if card.Subject != "" {
			persons = append(persons, card.Subject)
		}
	}
	if len(chapters) == 0 && len(persons) == 0 {
		return nil, nil
	}
	rows, err := db.Query(ctx, q.CompanionStills, scope.Version, chapters)
	if err != nil {
		return nil, err
	}
	stills, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (s mediaStill, err error) {
		err = row.Scan(&s.chapter, &s.episode, &s.label, &s.scene, &s.block, &s.place, &s.image, &s.priority, &s.referenceBlock)
		return
	})
	if err != nil {
		return nil, err
	}
	var media []ExplorationMedia
	seen := map[string]bool{}
	for _, card := range refs {
		for _, loc := range cardLocations(scope, card) {
			for _, s := range stills {
				if !stillMatches(s, loc) {
					continue
				}
				item := s.project(scope, card.ID)
				if item.ID == "" {
					continue
				}
				if seen[item.ID] {
					break
				}
				item.AfterParagraph = paragraph
				seen[item.ID] = true
				media = append(media, item)
				break
			}
		}
	}
	if len(media) > 0 {
		return media[:min(3, len(media))], nil
	}
	rows, err = db.Query(ctx, q.CompanionPeople, scope.Version, persons, chapters)
	if err != nil {
		return nil, err
	}
	people, err := pgx.CollectRows(rows, pgx.RowToStructByPos[MediaPerson])
	if err != nil {
		return nil, err
	}
	var cast []MediaPerson
	var ids []string
	for _, p := range people {
		p.Portrait = mediaImage(p.Portrait)
		if p.Portrait == "" || !localPersonLink.MatchString(p.Href) {
			continue
		}
		for _, c := range refs {
			if c.Subject == p.Slug || strings.Contains(c.Text, p.Name) {
				cast = append(cast, p)
				if !slices.Contains(ids, c.ID) {
					ids = append(ids, c.ID)
				}
				break
			}
		}
		if len(cast) == 4 {
			break
		}
	}
	if len(cast) == 0 {
		return nil, nil
	}
	item := ExplorationMedia{Kind: "cast_strip", AfterParagraph: paragraph, CardIDs: ids, People: cast}
	if len(cast) == 1 {
		item.Kind = "character_card"
		item.Person = &cast[0]
		item.People = nil
	}
	var slugs []string
	for _, p := range cast {
		slugs = append(slugs, p.Slug)
	}
	item.ID = mediaID(scope.Version, item.Kind, strings.Join(slugs, "/"))
	return []ExplorationMedia{item}, nil
}
