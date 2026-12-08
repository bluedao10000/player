package exploration

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	q "anime-agent/api/internal/repository/queries/exploration"
	"anime-agent/api/internal/service/companion"
)

const MediaDeadline = 180 * time.Millisecond

type FrozenMember = companion.Member
type FrozenScope struct {
	Work    string
	Version int64
	Members []FrozenMember
}

type MediaArt struct {
	AssetID    string `json:"assetId"`
	Image      string `json:"image"`
	SourceKind string `json:"sourceKind"`
	Credit     string `json:"credit"`
}

type MediaPerson struct {
	Slug     string    `json:"slug"`
	Name     string    `json:"name"`
	Portrait string    `json:"portrait,omitempty"`
	Href     string    `json:"href"`
	Art      *MediaArt `json:"art,omitempty"`
}

type ExplorationMedia struct {
	ID             string        `json:"id"`
	Kind           string        `json:"kind"`
	AfterParagraph int           `json:"afterParagraph"`
	CardIDs        []string      `json:"cardIds"`
	SourceHref     string        `json:"sourceHref,omitempty"`
	Person         *MediaPerson  `json:"person,omitempty"`
	Line           string        `json:"line,omitempty"`
	People         []MediaPerson `json:"people,omitempty"`
	Phase          string        `json:"phase,omitempty"`
	Quote          string        `json:"quote,omitempty"`
	Art            *MediaArt     `json:"art,omitempty"`
	Origin         string        `json:"origin,omitempty"`
	Image          string        `json:"image,omitempty"`
	Chapter        string        `json:"chapter,omitempty"`
	Scene          string        `json:"scene,omitempty"`
	Block          string        `json:"block,omitempty"`
	Href           string        `json:"href,omitempty"`
	Caption        string        `json:"caption,omitempty"`
	Credit         string        `json:"credit,omitempty"`
}

type MediaInput struct {
	Scope     FrozenScope
	Position  Position
	Question  string
	Text      string
	Paragraph int
	Cards     []Card
	Base      *companion.Base
	Reveal    bool
}

type MediaCandidate struct {
	Card  ExplorationMedia
	score [4]int
}

type MediaResult struct {
	Candidates []MediaCandidate
	Reasons    []string
}

type mediaLocator struct {
	Chapter string `json:"chapter"`
	Scene   string `json:"scene"`
	Block   string `json:"block"`
}

var (
	mediaSlug          = regexp.MustCompile(`^[a-z0-9-]+$`)
	mediaBlock         = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
	localMediaLink     = regexp.MustCompile(`^/(?:work/[a-z0-9-]+/scene/[a-z0-9-]+|(?:work/[a-z0-9-]+/chapter|story)/[a-z0-9-]+#[a-zA-Z0-9_-]+)$`)
	localPersonLink    = regexp.MustCompile(`^/(?:work/[a-z0-9-]+/)?character/[a-z0-9-]+$`)
	catalogImage       = regexp.MustCompile(`^/art/[a-zA-Z0-9_./~-]+$`)
	relationQuestion   = regexp.MustCompile(`关系|搭档|同伙|恋人|情侣|师徒|什么交情|怎么认识|怎么相处|一伙|在一起|来往|交情|教过|谁教|什么人`)
	personQuestion     = regexp.MustCompile(`是谁|谁是|叫什么|认出|认人|哪位|哪个是|哪一个是|长什么样|身份|谁呀|认一下|认一认|是谁呀|肖像|头像|角色图`)
	sceneQuestion      = regexp.MustCompile(`哪段|哪一段|哪一幕|回看|重看|再看|原段|镜头|在哪里|怎么|怎样|如何|为何|为什么|什么|做了|发生|哪里|哪儿|发现|哪句|画面|怎么说|哪一处|第.{0,5}集`)
	emotionQuestion    = regexp.MustCompile(`^(看完|这集|这部|这一幕)?(真的|我|感觉|有点|好|太|还|挺|实在|心里|特别|真)*(难受|心疼|唏嘘|压抑|喜欢|后劲|揪心|酸|很难受|想哭|感动)|觉得怎么样|陪我聊聊|随便聊|整体氛围|为什么这么难受|哪里戳到你`)
	comparisonQuestion = regexp.MustCompile(`比较|对比|分别|串讲|串起来|前后两段|两个转折|从.{1,24}到.{1,24}(梳理|讲讲|变化)`)
	repeatQuestion     = regexp.MustCompile(`再看.{0,12}(卡|图|照|插画|这段|那段)|重看|再给我看|再看一次|再看一遍|再挂`)
	explicitRelation   = regexp.MustCompile(`恋人|情侣|夫妻|伴侣|搭档|同伴|同伙|合伙|队友|家人|兄弟|姐妹|朋友|师徒|父亲|母亲|女儿|儿子|教给|教过|师父|雇主|雇用|上下级|隶属|仇人|对手|互为`)
	interaction        = regexp.MustCompile(`一起|出手|替|教|跟着|递给|朝|拦|合伙|共同|联手|各自|照应|告知|回应|协作|合作|补了`)
)

func cardLocations(scope FrozenScope, card Card) []mediaLocator {
	if card.Kind == "web" || strings.HasPrefix(card.Href, "https://") {
		return nil
	}
	prefix := fmt.Sprintf("%s/%d/", scope.Work, scope.Version)
	if !strings.HasPrefix(card.ID, prefix) {
		return nil
	}
	var locs []mediaLocator
	add := func(loc mediaLocator) {
		if mediaSlug.MatchString(loc.Chapter) && (mediaSlug.MatchString(loc.Scene) || loc.Scene == "") &&
			(mediaBlock.MatchString(loc.Block) || loc.Block == "") && (loc.Scene != "" || loc.Block != "") &&
			!slices.Contains(locs, loc) {
			locs = append(locs, loc)
		}
	}
	chapter, _, _ := strings.Cut(strings.TrimPrefix(card.ID, prefix), "/")
	for _, id := range append(slices.Clone(card.EvidenceIDs), card.ID) {
		path, ok := strings.CutPrefix(id, prefix)
		if !ok {
			continue
		}
		member, key, _ := strings.Cut(path, "/")
		if member != chapter {
			continue
		}
		switch {
		case strings.HasPrefix(key, "evidence/companion-"):
			// This is a manifest reference ID, never a passage key.
		case strings.HasPrefix(key, "evidence/block/"):
			add(mediaLocator{Chapter: member, Block: strings.TrimPrefix(key, "evidence/block/")})
		case strings.HasPrefix(key, "evidence/"):
			add(mediaLocator{Chapter: member, Block: strings.TrimPrefix(key, "evidence/")})
		case strings.HasPrefix(key, "scene/"):
			add(mediaLocator{Chapter: member, Scene: strings.TrimPrefix(key, "scene/")})
		case strings.HasPrefix(key, "relation/"):
			scene, _, _ := strings.Cut(strings.TrimPrefix(key, "relation/"), "/")
			add(mediaLocator{Chapter: member, Scene: scene})
		}
	}
	// A receipt can supply its coordinate through a verified reader path. The
	// query still has to resolve the anchor inside this version and chapter.
	if localMediaLink.MatchString(card.Href) && strings.HasPrefix(strings.TrimPrefix(card.ID, prefix), chapter+"/") {
		href, _ := url.Parse(card.Href)
		switch {
		case strings.HasPrefix(href.Path, "/work/"+scope.Work+"/scene/"):
			add(mediaLocator{Chapter: chapter, Scene: strings.TrimPrefix(href.Path, "/work/"+scope.Work+"/scene/")})
		case href.Path == "/work/"+scope.Work+"/chapter/"+chapter || href.Path == "/story/"+chapter:
			if strings.HasPrefix(href.Fragment, "reading-") {
				add(mediaLocator{Chapter: chapter, Block: strings.TrimPrefix(href.Fragment, "reading-")})
			}
			if strings.HasPrefix(href.Fragment, "passage-") {
				add(mediaLocator{Chapter: chapter, Scene: strings.TrimPrefix(href.Fragment, "passage-")})
			}
		}
	}
	if len(locs) == 2 && (strings.Contains(card.ID, "/evidence/companion-") || strings.Contains(card.Href, "#passage-")) {
		if locs[0].Block == "" {
			locs[0], locs[1] = locs[1], locs[0]
		}
		if locs[0].Block != "" && locs[0].Scene == "" && locs[1].Scene != "" && locs[1].Block == "" {
			return []mediaLocator{{Chapter: chapter, Block: locs[0].Block, Scene: locs[1].Scene}}
		}
	}
	return locs
}

func mediaID(version int64, kind, target, phase string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d/%s/%s/%s", version, kind, target, phase)))
	return fmt.Sprintf("%s-%x", kind, sum[:12])
}

func ValidSettingMedia(m ExplorationMedia) bool {
	if !localMediaLink.MatchString(m.SourceHref) {
		return false
	}
	validPerson := func(p MediaPerson) bool {
		return mediaSlug.MatchString(p.Slug) && strings.TrimSpace(p.Name) != "" && localPersonLink.MatchString(p.Href) && strings.HasSuffix(p.Href, "/"+p.Slug) &&
			p.Art != nil && p.Art.SourceKind != "official_still" && validCatalogArt(*p.Art)
	}
	switch m.Kind {
	case "person":
		return m.Person != nil && validPerson(*m.Person) && strings.TrimSpace(m.Line) != ""
	case "relation":
		return len(m.People) == 2 && validPerson(m.People[0]) && validPerson(m.People[1]) &&
			m.People[0].Slug != m.People[1].Slug && m.People[0].Art.AssetID != m.People[1].Art.AssetID &&
			strings.TrimSpace(m.Line) != "" && strings.TrimSpace(m.Phase) != ""
	case "scene":
		return mediaSlug.MatchString(m.Chapter) && (mediaSlug.MatchString(m.Scene) || mediaBlock.MatchString(m.Block)) &&
			strings.TrimSpace(m.Quote) != "" && (m.Art == nil || m.Art.SourceKind != "official_art" && validCatalogArt(*m.Art))
	default:
		return false
	}
}

func validCatalogArt(a MediaArt) bool {
	return a.AssetID != "" && strings.TrimSpace(a.Credit) != "" &&
		catalogImage.MatchString(a.Image) && !strings.Contains(a.Image, "..") &&
		slices.Contains([]string{"official_still", "official_art", "editorial", "ai_guide"}, a.SourceKind)
}

type mediaAnchor struct {
	mediaLocator
	Text            string
	Title           string
	Href            string
	ChapterPosition int `json:"chapter_position"`
	PassagePosition int `json:"passage_position"`
	ScenePosition   int `json:"scene_position"`
	People          []string
}

type catalogAsset struct {
	MediaArt
	Usage, Target                  string
	EarliestChapter, EarliestScene string
	FirstPosition                  *int
	FirstScenePosition             int
	Reveals                        bool
}

type mediaIdentity struct {
	MediaPerson
	Role   string
	Names  []string
	Titles []string
}

func (a mediaAnchor) matches(loc mediaLocator) bool {
	return a.Chapter == loc.Chapter && (loc.Scene == "" || loc.Scene == a.Scene) && (loc.Block == "" || loc.Block == a.Block)
}

func (a mediaAnchor) key() string { return strings.Join([]string{a.Chapter, a.Scene, a.Block}, "/") }

func (a catalogAsset) available(in MediaInput, anchor mediaAnchor) bool {
	if !validCatalogArt(a.MediaArt) || a.Reveals && !in.Reveal {
		return false
	}
	if a.EarliestChapter == "" {
		return !a.Reveals
	}
	if a.FirstPosition == nil || a.EarliestScene != "" && a.FirstScenePosition == 0 {
		return false
	}
	limit := -1
	if in.Position.Kind != "work" {
		limit = slices.IndexFunc(in.Scope.Members, func(m FrozenMember) bool { return m.Chapter == in.Position.Chapter })
	}
	if a.Usage == "scene" && !in.Reveal && in.Position.Scene != "" && in.Position.Chapter == anchor.Chapter && in.Position.Scene != anchor.Scene {
		return false
	}
	if limit < 0 && !in.Reveal {
		// Work-level answers may display a precise bound scene, but do not infer
		// a costume phase for a work-level portrait.
		return a.Usage == "scene" && a.EarliestChapter == anchor.Chapter &&
			(a.EarliestScene == "" || a.EarliestScene == anchor.Scene)
	}
	var chapterPos int
	if limit >= 0 {
		chapterPos = in.Scope.Members[limit].Position
	}
	scene := in.Position.Scene
	if in.Reveal || a.Usage == "scene" && anchor.Chapter == in.Position.Chapter && scene == "" {
		chapterPos, scene = anchor.ChapterPosition, anchor.Scene
	}
	if *a.FirstPosition != chapterPos {
		return *a.FirstPosition < chapterPos
	}
	if a.EarliestScene == "" || a.EarliestScene == scene {
		return true
	}
	return scene != "" && scene == anchor.Scene && a.FirstScenePosition <= anchor.ScenePosition
}

func mediaIntent(question string) string {
	switch {
	case emotionQuestion.MatchString(question) && !repeatQuestion.MatchString(question):
		return ""
	case relationQuestion.MatchString(question):
		return "relation"
	case personQuestion.MatchString(question):
		return "person"
	case sceneQuestion.MatchString(question):
		return "scene"
	default:
		return ""
	}
}

func mentioned(text string, names []string) bool {
	return slices.ContainsFunc(names, func(name string) bool { return lengthMatch(text, name) })
}

// mediaTitles derives possible forms of address from published cast metadata.
func mediaTitles(person mediaIdentity) []string {
	var titles []string
	for _, clause := range strings.FieldsFunc(person.Role, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r)
	}) {
		// Keep the role in a possessive description such as “X's partner”,
		// where the qualifier can be another member of the cast.
		if index := strings.LastIndex(clause, "的"); index >= 0 {
			clause = clause[index+len("的"):]
		}
		if clause != "" {
			titles = append(titles, clause)
		}
	}
	// Some cast entries use a formal title as their display name. Its shorter
	// form can occur in the text even when the role blurb uses different words.
	if len([]rune(person.Name)) >= 4 {
		titles = append(titles, person.Name)
	}
	for _, title := range titles {
		if strings.IndexFunc(title, func(r rune) bool { return !unicode.Is(unicode.Han, r) }) >= 0 {
			continue
		}
		word := []rune(title)
		for size := 2; size <= 4 && size < len(word); size++ {
			titles = append(titles, string(word[len(word)-size:]))
		}
	}
	return titles
}

func setMediaNames(people, roster []mediaIdentity, base *companion.Base) {
	aliases := map[string][]string{}
	if base != nil {
		for _, p := range base.Characters {
			aliases[p.ID] = append(aliases[p.ID], p.Aliases...)
		}
	}
	nameOwners, titleOwners := map[string]string{}, map[string]string{}
	register := func(owners map[string]string, slug string, terms []string) {
		for _, term := range terms {
			key := strings.ToLower(strings.TrimSpace(term))
			if owner, ok := owners[key]; !ok {
				owners[key] = slug
			} else if owner != slug {
				owners[key] = ""
			}
		}
	}
	for _, p := range roster {
		register(nameOwners, p.Slug, append([]string{p.Name}, aliases[p.Slug]...))
		register(titleOwners, p.Slug, mediaTitles(p))
	}
	for i := range people {
		p := &people[i]
		for _, name := range append([]string{p.Name}, aliases[p.Slug]...) {
			key := strings.ToLower(strings.TrimSpace(name))
			if nameOwners[key] == p.Slug && len([]rune(key)) >= 2 && !slices.Contains(p.Names, key) {
				p.Names = append(p.Names, key)
			}
		}
		for _, title := range mediaTitles(*p) {
			key := strings.ToLower(strings.TrimSpace(title))
			// An inferred form of address cannot claim a published name or alias.
			if _, named := nameOwners[key]; !named && titleOwners[key] == p.Slug &&
				len([]rune(key)) >= 2 && !slices.Contains(p.Titles, key) {
				p.Titles = append(p.Titles, key)
			}
		}
	}
}

func (p mediaIdentity) mentioned(text string) bool {
	return mentioned(text, p.Names) || mentioned(text, p.Titles)
}

func matchingPeople(text string, people []mediaIdentity) []string {
	// Match the longest full name before considering overlapping aliases. An
	// alias shared by different roles provides no identity on its own.
	matches := map[string][]string{}
	for _, p := range people {
		for _, name := range slices.Concat(p.Names, p.Titles) {
			if lengthMatch(text, name) && !slices.Contains(matches[name], p.Slug) {
				matches[name] = append(matches[name], p.Slug)
			}
		}
	}
	var result []string
	for name, slugs := range matches {
		overlap := false
		for other := range matches {
			if name != other && strings.Contains(other, name) {
				overlap = true
				break
			}
		}
		if len(slugs) == 1 && !overlap && !slices.Contains(result, slugs[0]) {
			result = append(result, slugs[0])
		}
	}
	slices.Sort(result)
	return result
}

func mediaSentences(text string) []string {
	return strings.Split(strings.NewReplacer("。", "。\n", "！", "！\n", "？", "？\n").Replace(text), "\n")
}

func mediaSentence(text string, predicate func(string) bool) string {
	for _, sentence := range mediaSentences(text) {
		sentence = strings.TrimSpace(sentence)
		if predicate(sentence) {
			return sentence
		}
	}
	return ""
}

func excerpt(text string) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) > 105 {
		runes = runes[:105]
	}
	return string(runes)
}

func phraseOverlap(question, text string) int {
	parts := []rune(question)
	var score int
	for i := 0; i+1 < len(parts); i++ {
		if unicode.IsLetter(parts[i]) && unicode.IsLetter(parts[i+1]) && strings.Contains(text, string(parts[i:i+2])) {
			score++
		}
	}
	return score
}

func portraitFor(in MediaInput, p mediaIdentity, a mediaAnchor, assets []catalogAsset) (MediaPerson, string, bool) {
	for _, item := range assets {
		if item.Usage == "portrait" && item.Target == p.Slug && item.available(in, a) {
			p.Art = &item.MediaArt
			return p.MediaPerson, item.EarliestChapter + "/" + item.EarliestScene, true
		}
	}
	return p.MediaPerson, "", false
}

func relationLine(in MediaInput, a mediaAnchor, x, y mediaIdentity, cards []Card, identities []mediaIdentity) string {
	inPassage := func(s string, p mediaIdentity) bool {
		// A title can connect two sentences when the same passage identifies
		// its bearer by name or an explicit alias.
		return mentioned(s, p.Names) || mentioned(s, p.Titles) && mentioned(a.Text, p.Names)
	}
	if line := mediaSentence(a.Text, func(s string) bool {
		return explicitRelation.MatchString(s) && inPassage(s, x) && inPassage(s, y)
	}); line != "" {
		return line
	}
	// The next sentence may explicitly name one endpoint as the other
	// endpoint's lover, but refer to the latter by a leading pronoun.
	var previous string
	for _, sentence := range mediaSentences(a.Text) {
		sentence = strings.TrimSpace(sentence)
		if explicitRelation.MatchString(sentence) && (strings.HasPrefix(sentence, "他") || strings.HasPrefix(sentence, "她")) {
			for _, pair := range [][2]mediaIdentity{{x, y}, {y, x}} {
				if !mentioned(sentence, pair[1].Names) || mentioned(previous, pair[1].Names) {
					continue
				}
				single := matchingPeople(previous, identities)
				if len(single) > 0 && slices.Contains(single, pair[0].Slug) {
					last := -1
					for _, p := range identities {
						for _, name := range p.Names {
							if i := strings.LastIndex(previous, name); len([]rune(name)) >= 2 && i > last {
								last = i
							}
						}
					}
					if last >= 0 && slices.ContainsFunc(pair[0].Names, func(name string) bool {
						return len([]rune(name)) >= 2 && strings.HasPrefix(previous[last:], name)
					}) {
						return previous + sentence
					}
				}
			}
		}
		previous = sentence
	}
	if in.Base == nil {
		return ""
	}
	for _, p := range in.Base.Characters {
		if p.ID != x.Slug && p.ID != y.Slug {
			continue
		}
		other := y.Slug
		if p.ID == y.Slug {
			other = x.Slug
		}
		for _, partner := range in.Base.Characters {
			if partner.ID != other {
				continue
			}
			for _, left := range append(slices.Clone(p.Facets), p.Contrast...) {
				for _, right := range append(slices.Clone(partner.Facets), partner.Contrast...) {
					for _, ref := range left.SourceRefs {
						if !slices.Contains(right.SourceRefs, ref) {
							continue
						}
						for _, card := range cards {
							if strings.HasSuffix(card.ID, "/evidence/companion-"+ref) {
								for _, fact := range []companion.Fact{left, right} {
									if explicitRelation.MatchString(fact.Text) && mentioned(fact.Text, x.Names) && mentioned(fact.Text, y.Names) {
										return fact.Text
									}
								}
							}
						}
					}
				}
			}
		}
	}
	return ""
}

func addMediaReason(result *MediaResult, reason string) {
	if !slices.Contains(result.Reasons, reason) {
		result.Reasons = append(result.Reasons, reason)
	}
}

// ResolveMedia uses one bounded query for all coordinate, identity and artwork
// candidates bound to this paragraph. Its deadline includes pool acquisition.
func ResolveMedia(ctx context.Context, db companion.Queryer, in MediaInput) (MediaResult, error) {
	intent := mediaIntent(in.Question)
	if intent == "" {
		return MediaResult{Reasons: []string{"normal_empty"}}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, MediaDeadline)
	defer cancel()
	result := MediaResult{}
	var locs []mediaLocator
	byCard := make(map[string][]mediaLocator)
	var peopleSlugs []string
	var members []string
	for _, member := range in.Scope.Members {
		members = append(members, member.Chapter)
	}
	addPerson := func(slug string) {
		if len(peopleSlugs) < 100 && mediaSlug.MatchString(slug) && !slices.Contains(peopleSlugs, slug) {
			peopleSlugs = append(peopleSlugs, slug)
		}
	}
	if in.Base != nil {
		for _, p := range in.Base.Characters {
			addPerson(p.ID)
		}
	}
	prefix := fmt.Sprintf("%s/%d/", in.Scope.Work, in.Scope.Version)
	for _, card := range in.Cards {
		if card.Kind != "web" && strings.HasPrefix(card.ID, prefix) {
			addPerson(card.Subject)
			addPerson(card.Object)
		}
		for _, loc := range cardLocations(in.Scope, card) {
			if !slices.Contains(members, loc.Chapter) || len(locs) >= 48 && !slices.Contains(locs, loc) {
				continue
			}
			if !slices.Contains(locs, loc) {
				locs = append(locs, loc)
			}
			byCard[card.ID] = append(byCard[card.ID], loc)
		}
	}
	if len(locs) == 0 {
		addMediaReason(&result, "binding_error")
		return result, nil
	}
	request, err := json.Marshal(locs)
	if err != nil {
		return result, err
	}
	var anchors []mediaAnchor
	var people, roster []mediaIdentity
	var assets []catalogAsset
	err = db.QueryRow(ctx, q.MediaCandidates, in.Scope.Work, in.Scope.Version, members, request, peopleSlugs).Scan(&anchors, &people, &assets, &roster)
	if err != nil {
		return result, err
	}
	setMediaNames(people, roster, in.Base)
	if len(anchors) == 0 {
		addMediaReason(&result, "binding_error")
		return result, nil
	}
	requested := matchingPeople(in.Question, people)
	if intent == "person" && len(requested) > 1 && !comparisonQuestion.MatchString(in.Question) {
		focus := []string{}
		for _, cue := range personQuestion.FindAllStringIndex(in.Question, -1) {
			left, right := strings.TrimSpace(in.Question[:cue[0]]), strings.TrimSpace(in.Question[cue[1]:])
			for _, p := range people {
				if slices.Contains(requested, p.Slug) && slices.ContainsFunc(slices.Concat(p.Names, p.Titles), func(name string) bool {
					return len([]rune(name)) >= 2 && (strings.HasSuffix(left, name) || strings.HasPrefix(right, name))
				}) && !slices.Contains(focus, p.Slug) {
					focus = append(focus, p.Slug)
				}
			}
		}
		if len(focus) == 1 {
			requested = focus
		}
	}
	discussed := matchingPeople(in.Text, people)
	limit := comparisonQuestion.MatchString(in.Question)
	for _, a := range anchors {
		if err := ctx.Err(); err != nil {
			return MediaResult{}, err
		}
		if !localMediaLink.MatchString(a.Href) || a.Text == "" {
			continue
		}
		bound := []Card{}
		subjects := []string{}
		baseMatch := 0
		for _, card := range in.Cards {
			if slices.ContainsFunc(byCard[card.ID], a.matches) {
				bound = append(bound, card)
				subjects = append(subjects, card.Subject, card.Object)
				if card.Href == a.Href || card.Href == strings.Replace(a.Href, "#reading-", "#passage-", 1) {
					baseMatch = 1
				}
			}
		}
		if len(bound) == 0 {
			continue
		}
		cardIDs := make([]string, 0, len(bound))
		for _, card := range bound {
			cardIDs = append(cardIDs, card.ID)
		}
		slices.Sort(cardIDs)
		cardIDs = slices.Compact(cardIDs)
		pos := 0
		if in.Position.Chapter == a.Chapter {
			pos++
			if in.Position.Scene == a.Scene && a.Scene != "" || in.Position.Anchor == a.Block {
				pos++
			}
		}
		exact := baseMatch
		if a.Scene != "" {
			exact++
		}
		score := [4]int{3, 0, exact, pos*3 + phraseOverlap(in.Question, a.Text)}
		shell := ExplorationMedia{AfterParagraph: in.Paragraph, CardIDs: cardIDs, SourceHref: a.Href}
		identities := make([]mediaIdentity, 0, 2)
		for _, p := range people {
			if !localPersonLink.MatchString(p.Href) || !p.mentioned(a.Text) && !slices.Contains(a.People, p.Slug) && !slices.Contains(subjects, p.Slug) {
				continue
			}
			if slices.Contains(requested, p.Slug) || len(requested) == 0 && (slices.Contains(subjects, p.Slug) || slices.Contains(discussed, p.Slug)) {
				identities = append(identities, p)
			}
		}
		if intent == "person" || limit && len(requested) > 0 && intent == "scene" {
			if len(identities) == 1 || limit && len(requested) > 1 {
				for _, p := range identities {
					line := mediaSentence(a.Text, func(s string) bool { return p.mentioned(s) })
					if line == "" && (slices.Contains(a.People, p.Slug) || slices.Contains(subjects, p.Slug)) {
						line = a.Title + " · " + p.Role
					}
					if line == "" {
						continue
					}
					person, appearance, ok := portraitFor(in, p, a, assets)
					if !ok {
						addMediaReason(&result, "asset_missing")
						continue
					}
					card := shell
					card.ID, card.Kind, card.Person, card.Line = mediaID(in.Scope.Version, "person", p.Slug, a.Chapter+"@"+appearance), "person", &person, excerpt(line)
					rank := score
					rank[1] = 2
					if slices.Contains(subjects, p.Slug) {
						rank[1]++
					}
					if intent == "scene" {
						rank[0] = 2
					}
					result.Candidates = append(result.Candidates, MediaCandidate{Card: card, score: rank})
				}
			}
		}
		relationBackup := false
		if intent == "relation" && len(identities) == 2 && (len(requested) == 0 || len(requested) == 2) {
			x, y := identities[0], identities[1]
			line := relationLine(in, a, x, y, bound, people)
			if line != "" {
				one, onePhase, oneOK := portraitFor(in, x, a, assets)
				two, twoPhase, twoOK := portraitFor(in, y, a, assets)
				if oneOK && twoOK && one.Art.AssetID != two.Art.AssetID {
					target := strings.Join([]string{x.Slug, y.Slug}, "+")
					card := shell
					card.ID, card.Kind = mediaID(in.Scope.Version, "relation", target, a.Chapter+"@"+onePhase+"+"+twoPhase), "relation"
					card.People, card.Phase, card.Line = []MediaPerson{one, two}, a.Title, excerpt(line)
					rank := score
					rank[1] = 4
					result.Candidates = append(result.Candidates, MediaCandidate{Card: card, score: rank})
				} else {
					addMediaReason(&result, "asset_missing")
					relationBackup = true
				}
			} else {
				bothNamed := x.mentioned(a.Text) && y.mentioned(a.Text)
				relationBackup = bothNamed && interaction.MatchString(a.Text)
			}
		}
		if intent == "scene" || relationBackup {
			card := shell
			card.ID, card.Kind = mediaID(in.Scope.Version, "scene", a.key(), a.Chapter), "scene"
			card.Chapter, card.Scene, card.Block = a.Chapter, a.Scene, a.Block
			card.Quote = excerpt(a.Text)
			for _, item := range assets {
				if item.Usage == "scene" && slices.Contains([]string{a.key(), a.Chapter + "//" + a.Block, a.Chapter + "/" + a.Scene + "/"}, item.Target) &&
					item.available(in, a) {
					card.Art = &item.MediaArt
					break
				}
			}
			if card.Art == nil {
				addMediaReason(&result, "asset_missing")
			}
			rank := score
			if relationBackup {
				rank[0] = 1
			}
			result.Candidates = append(result.Candidates, MediaCandidate{Card: card, score: rank})
		}
	}
	if len(result.Candidates) == 0 && len(result.Reasons) == 0 {
		addMediaReason(&result, "normal_empty")
	}
	return result, nil
}

// PickMedia orders the finished paragraph batches together. Stable IDs encode
// version, type, target and phase; asset IDs are original-content digests.
func PickMedia(question string, batches []MediaResult, previous []ExplorationMedia) []ExplorationMedia {
	var candidates []MediaCandidate
	for _, batch := range batches {
		candidates = append(candidates, batch.Candidates...)
	}
	slices.SortStableFunc(candidates, func(a, b MediaCandidate) int {
		for i := range a.score {
			if n := cmp.Compare(b.score[i], a.score[i]); n != 0 {
				return n
			}
		}
		if n := cmp.Compare(a.Card.ID, b.Card.ID); n != 0 {
			return n
		}
		return cmp.Compare(a.Card.AfterParagraph, b.Card.AfterParagraph)
	})
	seenCards, seenAssets, seenTargets := map[string]bool{}, map[string]bool{}, map[string]bool{}
	assetIDs := func(c ExplorationMedia) []string {
		var ids []string
		if c.Art != nil {
			ids = append(ids, c.Art.AssetID)
		}
		if c.Person != nil && c.Person.Art != nil {
			ids = append(ids, c.Person.Art.AssetID)
		}
		for _, person := range c.People {
			if person.Art != nil {
				ids = append(ids, person.Art.AssetID)
			}
		}
		return ids
	}
	priorCards, priorAssets := map[string]bool{}, map[string]bool{}
	for _, card := range previous {
		priorCards[card.ID] = true
		for _, id := range assetIDs(card) {
			priorAssets[id] = true
		}
	}
	out := []ExplorationMedia{}
	maxCards := 1
	if comparisonQuestion.MatchString(question) {
		maxCards = 2
	}
	for _, candidate := range candidates {
		card := candidate.Card
		ids := assetIDs(card)
		target := card.SourceHref
		switch card.Kind {
		case "person":
			target = card.Person.Slug
		case "relation":
			target = card.People[0].Slug + "+" + card.People[1].Slug + "/" + card.SourceHref
		}
		if !ValidSettingMedia(card) || seenCards[card.ID] || seenTargets[target] ||
			slices.ContainsFunc(ids, func(id string) bool { return seenAssets[id] }) {
			continue
		}
		allAssetsSeen := len(ids) > 0 && !slices.ContainsFunc(ids, func(id string) bool { return !priorAssets[id] })
		repeated := priorCards[card.ID] || allAssetsSeen
		if repeated && !requestedMediaAgain(question, card) {
			continue
		}
		seenCards[card.ID], seenTargets[target] = true, true
		for _, id := range ids {
			seenAssets[id] = true
		}
		out = append(out, card)
		if len(out) == maxCards {
			break
		}
	}
	slices.SortStableFunc(out, func(a, b ExplorationMedia) int { return cmp.Compare(a.AfterParagraph, b.AfterParagraph) })
	return out
}

func requestedMediaAgain(question string, card ExplorationMedia) bool {
	if !repeatQuestion.MatchString(question) {
		return false
	}
	switch card.Kind {
	case "person":
		return lengthMatch(question, card.Person.Name)
	case "relation":
		return lengthMatch(question, card.People[0].Name) && lengthMatch(question, card.People[1].Name)
	case "scene":
		return phraseOverlap(question, card.Quote) >= 2 ||
			strings.Contains(question, "这段") || strings.Contains(question, "那段") || strings.Contains(question, "那一幕")
	default:
		return false
	}
}
