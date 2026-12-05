package exploration

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	q "anime-agent/api/internal/repository/queries/exploration"
	"anime-agent/api/internal/service/story"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var storyTools = map[string][]string{
	"get_work_profile":       {"work"},
	"get_character_profile":  {"character"},
	"get_character_state":    {"work", "character", "relationship", "world", "event", "narrative", "timeline", "style", "media"},
	"get_relationship":       {"relationship"},
	"get_world_knowledge":    {"world"},
	"get_story_events":       {"event", "timeline"},
	"get_event_causes":       {"event", "narrative"},
	"get_character_decision": {"character", "event"},
	"get_narrative_links":    {"narrative", "timeline"},
	"get_style_profile":      {"style"},
	"get_story_timeline":     {"timeline", "event"},
}

// These selectors distinguish an explicit causal or decision claim from a
// nearby event. Other tools use the assertion's domain directly.
func fitsTool(tool, predicate string) bool {
	family, _, _ := strings.Cut(predicate, ".")
	switch tool {
	case "get_event_causes":
		return slices.Contains([]string{"cause", "causes", "consequence", "precondition", "outcome"}, family)
	case "get_character_decision":
		return slices.Contains([]string{"decision", "choice", "alternative", "constraint", "belief", "knowledge", "goals", "motivation", "outcome"}, family)
	}
	return true
}

// A viewpoint requested by the reader applies to *all* callbacks for the turn.
// An ambiguous pronoun cannot authorize the model to choose a better-informed character.
type StoryScope struct {
	OpeningOnly      bool
	AllowSpoilers    bool
	Perspective      string
	Question         string
	Snapshot         string
	StoryAt          *int
	Chapters         []string // nil uses the legacy published-chapter lookup
	ValidateSnapshot func(context.Context, pgx.Tx) error
}

func LookupStoryAt(ctx context.Context, db *pgxpool.Pool, work, chapter, scene, tool, query string, version int64, anchor string, scope StoryScope) ([]Card, error) {
	if version < 1 {
		return nil, pgx.ErrNoRows
	}
	return lookup(ctx, db, work, chapter, scene, tool, query, version, anchor, scope)
}

type chapterSources struct {
	knownThrough     map[string]bool
	readerAssessment bool

	snapshot string
	storyAt  *int
	// Endpoints are immutable revisions. A single lookup has one reader, one
	// perspective, and one repeatable-read snapshot, so it can reuse this check.
	resolved map[int64]endpointResult

	visible                      map[string]bool
	cards                        map[string]map[string]Card
	work, current, scene, anchor string
	version                      int64
	tx                           pgx.Tx
}

func (c *chapterSources) find(ctx context.Context, ref story.Ref) (Card, bool, error) {
	if !c.visible[ref.Chapter] {
		return Card{}, false, nil
	}
	byID, ok := c.cards[ref.Chapter]
	if !ok {
		scene, anchor := "", ""
		if ref.Chapter == c.current {
			scene, anchor = c.scene, c.anchor
		}
		rows, err := c.tx.Query(ctx, q.Knowledge, c.work, c.version, ref.Chapter, scene, "search_evidence", anchor, false)
		if err != nil {
			return Card{}, false, err
		}
		byID = map[string]Card{}
		for rows.Next() {
			var card Card
			var aliases string
			if err = rows.Scan(&card.ID, &card.Kind, &card.Title, &card.Text, &card.Href, &card.Source, &aliases, &card.Position); err != nil {
				rows.Close()
				return Card{}, false, err
			}
			byID[card.ID] = card
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return Card{}, false, err
		}
		c.cards[ref.Chapter] = byID
	}
	id := fmt.Sprintf("%s/%d/%s/%s", c.work, c.version, ref.Chapter, ref.Key)
	card, ok := byID[id]
	return card, ok && story.Digest(card.Text, card.Source) == ref.Digest, nil
}

type endpointResult struct {
	card    Card
	visible bool
	current bool
}

func (c *chapterSources) endpoint(ctx context.Context, link story.Link, perspective string) (Card, bool, error) {
	if cached, ok := c.resolved[link.ID]; ok {
		return cached.card, cached.visible, nil
	}

	a, err := story.PublishedByID(ctx, c.tx, c.version, link.ID, c.snapshot)
	if errors.Is(err, pgx.ErrNoRows) {
		return Card{}, false, nil
	}
	if err != nil {
		return Card{}, false, err
	}
	if a.Key != link.Key {
		return Card{}, false, nil
	}
	card, ok, err := c.card(ctx, a, perspective)
	if err == nil {
		c.resolved[link.ID] = endpointResult{card: card, visible: ok, current: touchesChapter(a, c.current)}
	}
	return card, ok, err
}

func (c *chapterSources) card(ctx context.Context, a story.Assertion, perspective string) (Card, bool, error) {
	if c.storyAt != nil && (a.StoryFrom != nil && *c.storyAt < *a.StoryFrom || a.StoryTo != nil && *c.storyAt > *a.StoryTo) {
		return Card{}, false, nil
	}
	_, ok, err := c.find(ctx, a.Reveal)
	if !ok || err != nil {
		return Card{}, false, err
	}
	assessment := perspective != "" && c.readerAssessment && a.Domain == "character" && a.Subject == perspective && a.Predicate == "knowledge" && a.AssertionType == "fact" && c.storyAt == nil
	if assessment && c.knownThrough != nil && !c.knownThrough[a.Reveal.Chapter] {
		return Card{}, false, nil
	}
	if perspective != "" && !assessment {
		if c.storyAt != nil {
			at, stated := a.AwarenessStoryFrom[perspective]
			if !stated || *c.storyAt < at {
				return Card{}, false, nil
			}
		}
		known, exists := a.Awareness[perspective]
		if !exists || (c.knownThrough != nil && !c.knownThrough[known.Chapter]) {
			return Card{}, false, nil
		}
		if _, ok, err = c.find(ctx, known); !ok || err != nil {
			return Card{}, false, err
		}
	}
	var sources, ids []string
	var first Card
	for _, ref := range a.Evidence {
		p, ok, err := c.find(ctx, ref)
		if !ok || err != nil {
			return Card{}, false, err
		}
		if len(ids) == 0 {
			first = p
		}
		ids = append(ids, p.ID)
		if !slices.Contains(sources, p.Source) {
			sources = append(sources, p.Source)
		}
	}
	if len(ids) == 0 {
		return Card{}, false, nil
	}
	var links []CardLink
	for _, link := range a.Links {
		linked, ok, err := c.endpoint(ctx, link, perspective)
		if !ok || err != nil {
			return Card{}, false, err
		}
		links = append(links, CardLink{Kind: link.Kind, TargetID: linked.ID, EvidenceID: fmt.Sprintf("%s/%d/%s/%s", a.Work, a.Version, link.Evidence.Chapter, link.Evidence.Key)})
		for _, id := range linked.EvidenceIDs {
			if !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	id := fmt.Sprintf("%s/%d/assertion/%d", a.Work, a.Version, a.ID)
	scopeLabel := ""
	if assessment {
		scopeLabel = "reader_assessment"
		id += "/about/" + perspective
	} else if perspective != "" {
		scopeLabel = "character"
		id += "/as/" + perspective
	}
	return Card{KnowledgeScope: scopeLabel, Links: links, Subject: a.Subject, Object: a.Object, Perspective: perspective, ID: id, Kind: "assertion", Domain: a.Domain,
		Position: first.Position, Title: first.Title, Text: a.Text, Href: first.Href, Source: strings.Join(sources, " / "), AssertionType: a.AssertionType,
		Predicate: a.Predicate, EvidenceIDs: ids, Confidence: &a.Confidence, StoryFrom: a.StoryFrom, StoryTo: a.StoryTo,
		NarrativeOrder: a.NarrativeOrder, ReleaseOrder: a.ReleaseOrder}, true, nil
}

// A compound question can explicitly ask about two characters. Resolve each
// clause independently so mentioning the target of a suspicion does not grant
// access to that target's private knowledge.
func viewpointClauses(question string) []string {
	var clauses []string
	for _, part := range strings.FieldsFunc(strings.TrimSpace(question), func(r rune) bool { return strings.ContainsRune("。！？；?!;", r) }) {
		at := PerspectiveIndex(part)
		if at != nil {
			subject := strings.TrimSpace(part[:at[0]])
			if subject == "" || strings.HasPrefix(part[at[0]:], "视角") && subject == "从" {
				subject = part
			}
			clauses = append(clauses, subject)
		}
	}
	return clauses
}

var viewpointJoin = regexp.MustCompile(`(?i)和|与|以及|、|\s+and\s+`)
var viewpointEnglishPrefix = regexp.MustCompile(`(?i)^(what|which) (did|do|does) `)
var unnamedViewpoint = regexp.MustCompile(`(?i)(他|她|它|他们|她们|它们)(也|当时)?$|\b(he|she|they)( then)?$`)

func coordinatedViewpoints(clause string) ([]string, bool) {
	clean := strings.TrimSpace(scopeRules.preamble.ReplaceAllString(clause, ""))
	if subject, ok := strings.CutSuffix(clean, "分别"); ok {
		return viewpointJoin.Split(subject, -1), true
	}
	if subject, ok := strings.CutSuffix(strings.ToLower(clean), " each"); ok {
		return viewpointJoin.Split(viewpointEnglishPrefix.ReplaceAllString(subject, ""), -1), true
	}
	return []string{clause}, false
}

func readerPerspectives(ctx context.Context, tx pgx.Tx, version int64, clauses []string, requested string) ([]string, error) {
	if len(clauses) == 0 {
		return []string{requested}, nil
	}
	var allowed []string
	for _, clause := range clauses {
		subjects, coordinated := coordinatedViewpoints(clause)
		if coordinated && len(subjects) < 2 || !coordinated && unnamedViewpoint.MatchString(clause) {
			continue
		}
		var distinct []string
		for _, subject := range subjects {
			rows, err := tx.Query(ctx, q.Perspective, version, strings.TrimSpace(subject), coordinated)
			if err != nil {
				return nil, err
			}
			names, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return nil, err
			}
			if len(names) != 1 || slices.Contains(distinct, names[0]) {
				break
			}
			distinct = append(distinct, names[0])
		}
		if len(distinct) != len(subjects) {
			continue
		}
		for _, name := range distinct {
			if !slices.Contains(allowed, name) {
				allowed = append(allowed, name)
			}
		}
	}
	if requested != "" {
		if slices.Contains(allowed, requested) {
			return []string{requested}, nil
		}
		return nil, nil
	}
	return allowed, nil
}

func storyLookup(ctx context.Context, tx pgx.Tx, work, chapter, scene, tool, query string, version int64, anchor string, scope StoryScope) ([]Card, error) {
	clauses := viewpointClauses(scope.Question)
	if chapter == "" || scope.Question != "" && len(clauses) == 0 && (scope.Perspective != "" || tool == "get_character_state") {
		return []Card{}, nil
	}
	people, err := readerPerspectives(ctx, tx, version, clauses, scope.Perspective)
	if err != nil {
		return nil, err
	}
	var groups [][]candidate
	for _, person := range people {
		if tool == "get_character_state" && person == "" {
			continue
		}
		part, err := lookupForPerspective(ctx, tx, work, chapter, scene, tool, query, version, anchor, scope, person)
		if err != nil {
			return nil, err
		}
		if len(part) > 0 {
			groups = append(groups, part)
		}
	}
	var cards []Card
	for i := 0; i < cardLimit && len(groups) > 0; i++ {
		for _, group := range groups {
			if i < len(group) {
				cards = append(cards, group[i].Card)
				if len(cards) == cardLimit {
					return cards, nil
				}
			}
		}
		groups = slices.DeleteFunc(groups, func(group []candidate) bool { return i+1 >= len(group) })
	}
	if len(cards) == 0 && tool == "get_world_knowledge" && len(clauses) == 0 && scope.Perspective == "" && anchor != "unresolved" {
		card, ok, err := worldSettingCard(ctx, tx, work, version)
		if err != nil {
			return nil, err
		}
		if ok {
			return []Card{card}, nil
		}
	}
	return cards, nil
}

func worldSettingCard(ctx context.Context, tx pgx.Tx, work string, version int64) (Card, bool, error) {
	var card Card
	err := tx.QueryRow(ctx, q.WorldSetting, work, version).Scan(&card.ID, &card.Title, &card.Text, &card.Href, &card.Source)
	if errors.Is(err, pgx.ErrNoRows) {
		return Card{}, false, nil
	}
	if err != nil {
		return Card{}, false, err
	}
	card.Kind = "assertion"
	card.Domain = "world"
	card.Predicate = "world.setting"
	card.AssertionType = "fact"
	card.Subject = work
	card.EvidenceIDs = []string{card.ID}
	return card, true, nil
}

func touchesChapter(a story.Assertion, chapter string) bool {
	return a.Reveal.Chapter == chapter || slices.ContainsFunc(a.Evidence, func(ref story.Ref) bool {
		return ref.Chapter == chapter
	})
}

func storyNames(ctx context.Context, tx pgx.Tx, version int64) (map[string]string, error) {
	rows, err := tx.Query(ctx, q.StoryNames, version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names := map[string]string{}
	for rows.Next() {
		var slug, name, original string
		if err := rows.Scan(&slug, &name, &original); err != nil {
			return nil, err
		}
		names[slug] += " " + name + " " + original
	}
	return names, rows.Err()
}

func lookupForPerspective(ctx context.Context, tx pgx.Tx, work, chapter, scene, tool, query string, version int64, anchor string, scope StoryScope, perspective string) ([]candidate, error) {
	chapters, err := visibleChapters(ctx, tx, version, chapter, scope)
	if err != nil {
		return nil, err
	}
	sources := chapterSources{readerAssessment: tool == "get_character_state" && asksKnowledgeAssessment(scope.Question), snapshot: scope.Snapshot, storyAt: scope.StoryAt, resolved: map[int64]endpointResult{}, visible: map[string]bool{}, cards: map[string]map[string]Card{}, work: work, current: chapter, scene: scene, anchor: anchor, version: version, tx: tx}
	opening := scope.OpeningOnly || asksForOpening(scope.Question)
	for _, slug := range chapters {
		sources.visible[slug] = !opening || slug == chapter
	}
	if perspective != "" {
		list, required, err := knowledgeHorizon(ctx, tx, version, chapter, scope.Question, sources.visible)
		if err != nil {
			return nil, err
		}
		if required && len(list) == 0 {
			return []candidate{}, nil
		}
		sources.knownThrough = list
	}
	var assertions []story.Assertion
	if tool == "get_context" {
		assertions, err = story.PublishedLinked(ctx, tx, version, []string{"relationship", "event", "narrative", "timeline"}, scope.Snapshot)
	} else {
		assertions, err = story.Published(ctx, tx, version, storyTools[tool], scope.Snapshot)
	}
	if err != nil {
		return nil, err
	}
	terms := queryTerms(query)
	var names map[string]string
	if len(terms) > 0 && len(assertions) > 0 {
		names, err = storyNames(ctx, tx, version)
		if err != nil {
			return nil, err
		}
	}
	var ranked []candidate
	for _, a := range assertions {
		if !fitsTool(tool, a.Predicate) {
			continue
		}
		name := strings.Join([]string{a.Subject, a.Object, a.Key, a.Predicate, names[a.Subject], names[a.Object]}, " ")
		score := matchScore(terms, name, a.Text)
		if len(terms) > 0 && score == 0 && len(a.Links) == 0 {
			continue
		}
		card, visible, err := sources.card(ctx, a, perspective)
		if err != nil {
			return nil, err
		}
		if !visible {
			continue
		}
		current := touchesChapter(a, chapter)
		for _, link := range a.Links {
			target := sources.resolved[link.ID]
			current = current || target.current
			targetName := strings.Join([]string{link.Key, target.card.Subject, target.card.Object, names[target.card.Subject], names[target.card.Object]}, " ")
			if linkedScore := matchScore(terms, targetName, target.card.Text); linkedScore > 0 {
				// Prefer a direct match over an equally strong match on a visible target.
				score = max(score, max(1, linkedScore-1))
			}
		}
		if (tool != "get_context" || current) && (len(terms) == 0 || score > 0) {
			ranked = append(ranked, candidate{Card: card, score: score, current: current})
		}
	}
	if tool == "get_context" {
		return ranked, nil
	}
	slices.SortStableFunc(ranked, func(a, b candidate) int {
		if tool == "get_story_timeline" {
			if a.StoryFrom == nil && b.StoryFrom != nil {
				return 1
			}
			if a.StoryFrom != nil && b.StoryFrom == nil {
				return -1
			}
			if a.StoryFrom != nil && *a.StoryFrom != *b.StoryFrom {
				return cmp.Compare(*a.StoryFrom, *b.StoryFrom)
			}
		}
		if byScore := cmp.Compare(b.score, a.score); byScore != 0 {
			return byScore
		}
		if a.current && !b.current {
			return -1
		}
		if !a.current && b.current {
			return 1
		}
		return 0
	})
	return ranked[:min(len(ranked), cardLimit)], nil
}
