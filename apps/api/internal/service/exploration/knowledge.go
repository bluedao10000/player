package exploration

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	queries "anime-agent/api/internal/repository/queries/exploration"
)

var ErrUnknownTool = errors.New("unknown exploration tool")

type CardLink struct {
	Kind       string `json:"kind"`
	TargetID   string `json:"targetId"`
	EvidenceID string `json:"evidenceId"`
}

type Card struct {
	KnowledgeScope string     `json:"knowledgeScope,omitempty"`
	Links          []CardLink `json:"links,omitempty"`
	Perspective    string     `json:"perspective,omitempty"`
	Subject        string     `json:"subject,omitempty"`
	Object         string     `json:"object,omitempty"`

	Domain         string   `json:"domain,omitempty"`
	Predicate      string   `json:"predicate,omitempty"`
	AssertionType  string   `json:"assertionType,omitempty"`
	EvidenceIDs    []string `json:"evidenceIds,omitempty"`
	Confidence     *float64 `json:"confidence,omitempty"`
	StoryFrom      *int     `json:"storyFrom,omitempty"`
	StoryTo        *int     `json:"storyTo,omitempty"`
	NarrativeOrder *int     `json:"narrativeOrder,omitempty"`
	ReleaseOrder   *int     `json:"releaseOrder,omitempty"`

	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Title       string `json:"title"`
	Text        string `json:"text"`
	Href        string `json:"href"`
	Source      string `json:"source"`
	Position    int    `json:"position,omitempty"`
	Image       string `json:"image,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	RetrievedAt string `json:"retrievedAt,omitempty"`
}

const cardLimit = 12

// ResolveScope verifies that the chapter and scene belong to the published work.
// An omitted chapter uses the scene's chapter or the first published chapter.
// A published work with no chapters can be explored at work scope (empty chapter).
func ResolveScope(ctx context.Context, db *pgxpool.Pool, work, chapter, scene string) (string, error) {
	_, canonicalChapter, err := ResolveVersion(ctx, db, work, chapter, scene)
	return canonicalChapter, err
}

// ResolveVersion identifies the published release for a reader's position.
func ResolveVersion(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, work, chapter, scene string) (version int64, canonicalChapter string, err error) {
	err = db.QueryRow(ctx, queries.Scope, work, chapter, scene).Scan(&version, &canonicalChapter)
	return
}

// Lookup returns cards from one published chapter. The scene, when supplied,
// limits the visible facts within that chapter. A model query only ranks or
// filters the cards that passed those scope checks.
func Lookup(ctx context.Context, db *pgxpool.Pool, work, chapter, scene, tool, query string) ([]Card, error) {
	return lookup(ctx, db, work, chapter, scene, tool, query, 0, "", StoryScope{})
}

// LookupVersion binds a tool call to the release recorded at turn submission.
func LookupVersion(ctx context.Context, db *pgxpool.Pool, work, chapter, scene, tool, query string, version int64) ([]Card, error) {
	return LookupAt(ctx, db, work, chapter, scene, tool, query, version, "")
}

// LookupAt additionally limits chapter evidence to the stored reader anchor.
func LookupAt(ctx context.Context, db *pgxpool.Pool, work, chapter, scene, tool, query string, version int64, anchor string) ([]Card, error) {
	if version <= 0 {
		return nil, pgx.ErrNoRows
	}
	return lookup(ctx, db, work, chapter, scene, tool, query, version, anchor, StoryScope{})
}

func lookup(ctx context.Context, db *pgxpool.Pool, work, chapter, scene, tool, query string, expectedVersion int64, anchor string, scope StoryScope) ([]Card, error) {
	switch tool {
	case "resolve_entity", "get_context", "get_relations", "get_timeline", "search_evidence":
	default:
		if _, ok := storyTools[tool]; !ok {
			return nil, ErrUnknownTool
		}
	}
	tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var version int64
	if err := tx.QueryRow(ctx, queries.Scope, work, chapter, scene).Scan(&version, &chapter); err != nil {
		return nil, err
	}
	if expectedVersion != 0 && version != expectedVersion {
		return nil, pgx.ErrNoRows
	}
	if scope.ValidateSnapshot != nil {
		if err := scope.ValidateSnapshot(ctx, tx); err != nil {
			return nil, err
		}
	}
	if scope.Chapters != nil && chapter != "" && !slices.Contains(scope.Chapters, chapter) {
		return nil, pgx.ErrNoRows
	}
	scope.AllowSpoilers = scope.AllowSpoilers || anchor == "allow-spoilers"
	if scope.AllowSpoilers {
		anchor = ""
	}
	opening := scope.OpeningOnly || asksForOpening(scope.Question)
	if scene == "" && opening {
		safeAnchor, err := openingAnchor(ctx, tx, work, version, chapter, anchor)
		if err != nil || safeAnchor == "" {
			return []Card{}, err
		}
		anchor = safeAnchor
	}
	if _, ok := storyTools[tool]; ok {
		return storyLookup(ctx, tx, work, chapter, scene, tool, query, version, anchor, scope)
	}
	if scope.Perspective != "" || len(viewpointClauses(scope.Question)) > 0 {
		return []Card{}, nil
	}
	scanKnowledge := func(chapterSlug, sceneSlug, anchorSlug string, includeEdition, isCurrent bool) ([]candidate, error) {
		rows, err := tx.Query(ctx, queries.Knowledge, work, version, chapterSlug, sceneSlug, tool, anchorSlug, includeEdition)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []candidate
		for rows.Next() {
			var c candidate
			if err := rows.Scan(&c.ID, &c.Kind, &c.Title, &c.Text, &c.Href, &c.Source, &c.aliases, &c.Position); err != nil {
				return nil, err
			}
			c.current = isCurrent
			out = append(out, c)
		}
		return out, rows.Err()
	}

	candidates, err := scanKnowledge(chapter, scene, anchor, asksEdition(query), true)
	if err != nil {
		return nil, err
	}
	// When browsing at chapter/work level (not locked to a single scene, unresolved
	// anchor, or chapter-opening query), allow lookups to also inspect earlier
	// already-visible chapters so recurring characters and plot facts remain findable.
	if scene == "" && chapter != "" && anchor != "unresolved" && !opening &&
		tool != "get_timeline" && (len(queryTerms(query)) > 0 || tool == "resolve_entity" || scope.AllowSpoilers) {
		chapters, err := visibleChapters(ctx, tx, version, chapter, scope)
		if err != nil {
			return nil, err
		}
		for i := len(chapters) - 1; i >= 0; i-- {
			slug := chapters[i]
			if slug == chapter {
				continue
			}
			more, err := scanKnowledge(slug, "", "", false, false)
			if err != nil {
				return nil, err
			}
			candidates = append(candidates, more...)
		}
	}
	if tool == "get_context" && len(queryTerms(query)) > 0 {
		graph, err := lookupForPerspective(ctx, tx, work, chapter, scene, tool, query, version, anchor, scope, "")
		if err != nil {
			return nil, err
		}
		candidates = append(candidates, graph...)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return selectCards(candidates, tool, query), nil
}

func visibleChapters(ctx context.Context, tx pgx.Tx, version int64, chapter string, scope StoryScope) ([]string, error) {
	if scope.Chapters != nil {
		return scope.Chapters, nil
	}
	rows, err := tx.Query(ctx, queries.ThroughChapter, version, chapter, scope.AllowSpoilers)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

type candidate struct {
	Card
	aliases string
	score   int
	current bool
}

func asksEdition(query string) bool {
	query = strings.ToLower(query)
	for _, term := range []string{"版本", "版次", "真人", "动画", "改编", "网飞", "netflix", "edition", "adaptation", "live-action", "anime"} {
		if strings.Contains(query, term) {
			return true
		}
	}
	return false
}

func queryTerms(query string) []string {
	terms := strings.FieldsFunc(strings.ToLower(query), func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsPunct(r) && !strings.ContainsRune("-_.·", r)
	})
	seen := make(map[string]bool, len(terms))
	return slices.DeleteFunc(terms, func(term string) bool {
		found := seen[term]
		seen[term] = true
		return found
	})
}

func matchScore(terms []string, name, body string) int {
	name, body = strings.ToLower(name), strings.ToLower(body)
	var score int
	for _, term := range terms {
		if strings.Contains(name, term) {
			score += 3
		} else if strings.Contains(body, term) {
			score++
		}
	}
	return score
}

func selectCards(candidates []candidate, tool, query string) []Card {
	terms := queryTerms(query)
	if tool != "get_timeline" {
		for i := range candidates {
			c := &candidates[i]
			if c.Kind == "assertion" {
				continue
			}
			body := c.Text
			if tool == "resolve_entity" {
				body = ""
			}
			c.score = matchScore(terms, c.Title+" "+c.aliases, body)
		}
		slices.SortStableFunc(candidates, func(a, b candidate) int {
			if a.score != b.score {
				return b.score - a.score
			}
			if a.current != b.current {
				if a.current {
					return -1
				}
				return 1
			}
			if (len(a.Links) > 0) != (len(b.Links) > 0) {
				if len(a.Links) > 0 {
					return -1
				}
				return 1
			}
			return 0
		})
	}

	cards := make([]Card, 0, min(len(candidates), cardLimit))
	seen := make(map[string]bool)
	for _, c := range candidates {
		if len(terms) > 0 && c.score == 0 && !strings.HasSuffix(c.ID, "/edition") && (tool == "resolve_entity" || tool == "search_evidence" || tool == "get_relations") {
			continue
		}
		if seen[c.ID] {
			continue
		}
		seen[c.ID] = true
		cards = append(cards, c.Card)
		if len(cards) == cardLimit {
			break
		}
	}
	return cards
}

var futureTermNoise = regexp.MustCompile(`(?i)后来|之后|后面|接下来|究竟|到底|会不会|有没有|哪[里裡]|还会|发生了|是什么|是多少|是什么样|做了|分别|以及|发现|遇到|遇见|第\s*[0-9零〇一二两三四五六七八九十百千]+\s*[集话話]`)
var futureParticles = regexp.MustCompile(`[在把被给和与跟了着过吗呢]`)

// FutureEvidenceExists reports only whether the current publication contains
// a matching later fact. The future evidence never leaves the SQL statement.
func FutureEvidenceExists(ctx context.Context, tx pgx.Tx, scope FrozenScope, question string) (bool, error) {
	if scope.AllowSpoilers {
		return false, nil
	}
	episodeMatches := episodeMention.FindAllStringSubmatch(question, -1)
	episodes := []int{}
	for _, match := range episodeMatches {
		if episode := episodeNumber(match[1] + match[2]); episode > 0 {
			episodes = append(episodes, episode)
		}
	}
	topic := questionWords.ReplaceAllString(futureTermNoise.ReplaceAllString(question, " "), " ")
	peopleTerms := queryTerms(topic)
	// Match names against the whole question before stop-word removal can split them.
	if phrase := strings.Join(strings.Fields(strings.ToLower(question)), " "); phrase != "" {
		peopleTerms = append(peopleTerms, phrase)
	}
	terms := queryTerms(futureParticles.ReplaceAllString(topic, " "))
	for i, term := range terms {
		if utf8.RuneCountInString(term) > 2 {
			terms[i] = strings.TrimRight(term, "上里中")
		}
	}
	terms = slices.DeleteFunc(terms, func(term string) bool {
		return utf8.RuneCountInString(term) < 2 || futureQuestion.MatchString(term) ||
			episodeMention.MatchString(term) || requestsMetadata(term)
	})
	if len(peopleTerms) == 0 && len(episodes) == 0 {
		return false, nil
	}
	snapshot := scope.StorySnapshot
	if snapshot == "" {
		snapshot = "1:1:"
	}
	var exists bool
	err := tx.QueryRow(ctx, queries.FrozenPositions+queries.FuturePositions+queries.FutureEvidence,
		append(scope.positionArgs(true), terms, snapshot, episodes, PublicResearchQuestion(question) && requestsMetadata(question), peopleTerms)...).Scan(&exists)
	return exists, err
}

// CompanionScope keeps future labels inside the server-side output guard.
type CompanionScope struct {
	Episodes     map[int]bool
	HiddenLabels []string
	People       []CharacterName
}

func ReadCompanionScope(ctx context.Context, tx pgx.Tx, scope FrozenScope) (result CompanionScope, err error) {
	people, err := visiblePeople(ctx, tx, scope)
	if err != nil {
		return result, err
	}
	result.People = characterNames(people, nil)
	if scope.AllowSpoilers && !CompanionOpening(scope.Question) {
		return result, nil
	}
	result.Episodes = map[int]bool{}
	rows, err := tx.Query(ctx, queries.FrozenPositions+queries.FuturePositions+queries.CompanionScope, scope.positionArgs(true)...)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var kind, value string
		if err := rows.Scan(&kind, &value); err != nil {
			return result, err
		}
		if kind == "episode" {
			result.Episodes[episodeNumber(value)] = true
		} else {
			result.HiddenLabels = append(result.HiddenLabels, value)
		}
	}
	return result, rows.Err()
}

func (s CompanionScope) permits(text string) bool {
	if s.Episodes != nil {
		for _, match := range episodeMention.FindAllStringSubmatch(text, -1) {
			if !s.Episodes[episodeNumber(match[1]+match[2])] {
				return false
			}
		}
	}
	return !slices.ContainsFunc(s.HiddenLabels, func(label string) bool { return mentionsName(text, label) })
}
