package exploration

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"anime-agent/api/internal/service/aiprovider"
)

type ToolReceipt struct {
	Dispatch bool
	ID       int64
	Status   string
	Cards    []Card
}

type HistoryEntry struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
}

type EvidenceBinding struct {
	Paragraph int
	CardIDs   []string
}

type TurnTools interface {
	Stage(string) error
	EmitPreview(delta string, fromByte int)
	BeginTool(tool, query string) (ToolReceipt, error)
	EndTool(id int64, cards []Card, errorCode, perspective string, storyAt *int) error
	Lookup(context.Context, string, string) ([]Card, error)
	History(context.Context) ([]HistoryEntry, error)
	Search(context.Context, string) ([]Card, error)
	FutureEvidenceExists(context.Context, string) (bool, error)
	CompanionScope(context.Context) (CompanionScope, error)
	Publish(string, []Card, CompanionUpdate) error
}

type TurnResult struct {
	Outcome      string
	AnswerStatus string
	ErrorCode    string
}

// ErrScopeChanged indicates the turn's frozen publication is no longer current.
var ErrScopeChanged = errors.New("exploration publication changed")

// Orchestrator keeps no turn state between calls. Only the owner-bound tools
// can read the scope or publish an answer.
type Orchestrator struct {
	Model aiprovider.Client
}

func (o Orchestrator) Execute(ctx context.Context, question string, allowSpoilers bool, subject string, tools TurnTools) (result TurnResult, err error) {
	defer func() {
		if errors.Is(err, ErrScopeChanged) {
			result.ErrorCode = "scope_changed"
		}
	}()
	if err := tools.Stage("understand"); err != nil {
		return TurnResult{}, err
	}
	policy := newLookupPolicy(question, allowSpoilers)
	if err := tools.Stage("gather"); err != nil {
		return TurnResult{}, err
	}
	var history []HistoryEntry
	// Opening and viewpoint turns have a narrower boundary than recent chat.
	if !CompanionOpening(question) && !policy.perspective && !policy.withheld {
		history, err = tools.History(ctx)
		if err != nil {
			return TurnResult{}, err
		}
	}
	conversational := !policy.public && !policy.perspective && !policy.withheld &&
		conversationalTurn.MatchString(strings.TrimSpace(question))
	terms := strings.Join(policy.terms, " ")
	if conversational {
		// An unqualified reaction starts with the current scene or chapter.
		policy.tool, terms = "get_context", ""
	}
	cards, err := lookupTurn(ctx, tools, policy.tool, question, terms)
	if err != nil {
		return TurnResult{}, err
	}
	var guard CompanionScope
	if !policy.withheld {
		guard, err = tools.CompanionScope(ctx)
		if err != nil {
			return TurnResult{}, err
		}
		policy.knownPeople = guard.People
		if !policy.perspective {
			policy.people = resolveCharacterNames(guard.People, question)
			if len(policy.people) == 0 && pronounQuestion.MatchString(question) {
				policy.people = historyCharacterNames(guard.People, history)
			}
		}
	}
	if !CompanionOpening(question) && !guard.permits(question) {
		policy.withheld = true
	}
	excerpts := policy.excerpts(cards)
	if len(excerpts) == 0 && policy.tool != "get_context" && !policy.perspective && !policy.withheld {
		cards, err = lookupTurn(ctx, tools, "get_context", question, terms)
		if err != nil {
			return TurnResult{}, err
		}
		fallback := policy
		fallback.tool = "get_context"
		excerpts = fallback.excerpts(cards)
	}
	outcome := "local_answer"
	blocked := policy.withheld
	if len(excerpts) == 0 && !allowSpoilers && !blocked {
		blocked, err = tools.FutureEvidenceExists(ctx, question)
		if err != nil {
			return TurnResult{}, err
		}
	}
	if !blocked && conversational && len(excerpts) == 0 && len(cards) > 0 {
		local := policy
		local.terms = nil
		local.conversational = true
		excerpts = local.excerpts(cards)
	}
	canSearch := !blocked && !policy.perspective && (allowSpoilers || policy.public && requestsMetadata(question))
	if len(excerpts) == 0 && canSearch {
		if query := policy.searchQuery(); query != "" {
			people := policy.people
			if voiceQuestion(question) && len(people) > 0 {
				for _, person := range people {
					for _, name := range []string{person.Name, person.Original} {
						if publicName.MatchString(name) && !mentionsName(query, name) {
							query += " " + name
						}
					}
				}
				query = compact(query, 240)
			}
			webCards, code, err := searchTurn(ctx, tools, query, policy, people)
			if err != nil {
				return TurnResult{ErrorCode: code}, err
			}
			excerpts = policy.excerpts(webCards)
			outcome = "web_fallback"
		}
	}
	excerpts = slices.DeleteFunc(excerpts, func(item excerpt) bool { return !guard.permits(item.Text) })
	if err := tools.Stage("compose"); err != nil {
		return TurnResult{}, err
	}
	if len(excerpts) == 0 {
		outcome, answer := "no_evidence", gapCopy
		switch {
		case blocked:
			outcome, answer = "spoiler_blocked", spoilerCopy
		case !allowSpoilers && !policy.perspective && !canSearch && (policy.public || CompanionArtifactKind(question) != "" || asksWiderScope.MatchString(question)):
			outcome, answer = "scope_consent_required", consentCopy
		}
		if err := tools.Stage("check"); err != nil {
			return TurnResult{}, err
		}
		return TurnResult{Outcome: outcome, AnswerStatus: "gap"}, tools.Publish(answer, nil, CompanionUpdate{})
	}

	client := o.Model
	client.Subject = subject
	return synthesize(ctx, client, tools, outcome, question, history, excerpts, guard)
}

var pronounQuestion = regexp.MustCompile(`给[他她它]|[他她它](的|是|在|当时|为|怎)|(?i:\b(?:him|her|his|their)\b)`)

func historyCharacterNames(visible []CharacterName, history []HistoryEntry) []CharacterName {
	for i := len(history) - 1; i >= 0; i-- {
		for _, text := range []string{history[i].Question, history[i].Answer} {
			names := resolveCharacterNames(visible, text)
			if len(names) > 1 {
				return nil
			}
			if len(names) == 1 {
				return names
			}
		}
	}
	return nil
}

func lookupTurn(ctx context.Context, tools TurnTools, tool, question, terms string) ([]Card, error) {
	receipt, err := tools.BeginTool(tool, question)
	if err != nil {
		return nil, err
	}
	cards, err := tools.Lookup(ctx, tool, terms)
	if err != nil {
		code := "execution_failed"
		if errors.Is(err, ErrScopeChanged) {
			code = "scope_changed"
		}
		return nil, errors.Join(err, tools.EndTool(receipt.ID, nil, code, "", nil))
	}
	return cards, tools.EndTool(receipt.ID, cards, "", selectedPerspectives(cards), nil)
}

func selectedPerspectives(cards []Card) string {
	var names []string
	for _, card := range cards {
		if card.Perspective != "" && !slices.Contains(names, card.Perspective) {
			names = append(names, card.Perspective)
		}
	}
	return strings.Join(names, ",")
}

func searchTurn(ctx context.Context, tools TurnTools, query string, policy lookupPolicy, people []CharacterName) ([]Card, string, error) {
	receipt, err := tools.BeginTool("search_web", query)
	if err != nil {
		return nil, "", err
	}
	if receipt.Status == "completed" {
		return receipt.Cards, "", nil
	}
	if !receipt.Dispatch {
		return nil, "", errors.New("web search receipt is not available")
	}
	search, cancel := context.WithTimeout(ctx, 6*time.Second)
	cards, err := tools.Search(search, query)
	cancel()
	if err != nil {
		code, receiptCode := "", "execution_failed"
		switch {
		case errors.Is(err, ErrScopeChanged):
			receiptCode = "scope_changed"
		case ctx.Err() == nil:
			code, receiptCode = "search_unavailable", "search_unavailable"
		}
		if endErr := tools.EndTool(receipt.ID, nil, receiptCode, "", nil); endErr != nil {
			return nil, "", errors.Join(err, endErr)
		}
		return nil, code, err
	}
	cards = policy.webCards(cards, people)
	if err := tools.EndTool(receipt.ID, cards, "", "", nil); err != nil {
		return nil, "", err
	}
	return cards, "", nil
}

type lookupPolicy struct {
	question       string
	tool           string
	terms          []string
	shortTerms     []string
	public         bool
	perspective    bool
	allowSpoilers  bool
	withheld       bool
	conversational bool
	people         []CharacterName
	knownPeople    []CharacterName
}

var (
	questionWords        = regexp.MustCompile(`(?i)请问|帮我|告诉我|是谁|谁是|什么是|为什么|怎么|怎么样|怎样|什么|哪一?[个位些]|哪些|能否|可以|吗|呢|的|\b(what|who|why|how|where|when|which|is|are|was|were|does|did|the|an?|of|this|that|about|me|please|tell)\b`)
	futureQuestion       = regexp.MustCompile(`(?i)下一[集章回幕]|最后一[集章回幕]|结局|剧终|最终|\b(next episode|last episode|series finale|ending)\b`)
	asksWiderScope       = regexp.MustCompile(`(?i)全剧|全片|全集|整部|不同版本|全作品|后续|后面|更远|whole (series|story)`)
	organizationalFiller = regexp.MustCompile(`时间线|理一下|梳理|对比|总结|清单|整理|一览|关系图|人物|角色|世界观|设定|画个|画一[个张幅]?|这[集章部]|这一[集章]|剧情|要点|一下|全剧|全片|给我|并且|以及`)
	organizationIntent   = regexp.MustCompile(`时间线|理一下|梳理|对比|总结|清单|整理|一览|关系图`)
	conversationalTurn   = regexp.MustCompile(`^(?:(?:这(?:一)?[集章段幕]|刚才那段)(?:看得我|让我)?(?:真的|太|好|有点|很)?(?:难受|虐了?|感动|揪心|戳人|好看|喜欢|震撼|受不了)(?:了|啊|呀|呢|吧)*|(?:真|太|好)?(?:虐|喜欢|难受|揪心|感动|受不了)(?:了|啊|呀|呢|吧)*(?:这(?:一)?[集章段幕]|受不了)?|(?:聊聊|说说)(?:这|刚才那)(?:一)?[集章段幕](?:吧|吗)?)[。！？!?…～~ ]*$`)
	causalQuestion       = regexp.MustCompile(`(?i)为什么|为何|怎么会|\bwhy\b`)
)

func newLookupPolicy(question string, allowSpoilers bool) lookupPolicy {
	perspective := CharacterPerspective(question)
	p := lookupPolicy{
		question: question, tool: "get_context", public: !perspective && PublicResearchQuestion(question),
		perspective: perspective, allowSpoilers: allowSpoilers,
		withheld: !allowSpoilers && futureQuestion.MatchString(question),
	}
	if p.perspective {
		p.tool = "get_character_state"
	} else if rule := storyRule(question); rule != nil && !p.public {
		p.tool = rule.Primary
	} else if causalQuestion.MatchString(question) && !p.public {
		p.tool = "get_event_causes"
	}
	topic := question
	if CompanionArtifactKind(question) != "" {
		topic = organizationalFiller.ReplaceAllString(topic, " ")
	}
	terms := queryTerms(questionWords.ReplaceAllString(topic, " "))
	for _, term := range terms {
		runes := []rune(term)
		if len(runes) < 2 {
			continue
		}
		if len(runes) == 2 {
			p.shortTerms = append(p.shortTerms, term)
		}
		p.terms = append(p.terms, term)
		for i := 0; i+1 < len(runes); i++ {
			if unicode.Is(unicode.Han, runes[i]) && unicode.Is(unicode.Han, runes[i+1]) {
				p.terms = append(p.terms, string(runes[i:i+2]))
			}
		}
	}
	seen := map[string]bool{}
	p.terms = slices.DeleteFunc(p.terms, func(s string) bool {
		duplicate := seen[s]
		seen[s] = true
		return duplicate
	})
	p.terms = p.terms[:min(len(p.terms), 32)]
	return p
}

func (p lookupPolicy) searchQuery() string {
	var query string
	if p.public {
		// PublicResearchQuestion also accepts formatting and personal-contact
		// qualifiers. Only the actual research clauses go to external services.
		var requests []string
		for _, part := range scopeRules.boundary.Split(p.question, -1) {
			if part = strings.TrimSpace(part); scopeRules.request.MatchString(part) {
				requests = append(requests, part)
			}
		}
		query = strings.Join(requests, " ")
	} else {
		query = p.question
	}
	return compact(query, 240)
}

type excerpt struct {
	Text string `json:"text"`
	card Card
}

func (p lookupPolicy) excerpts(cards []Card) []excerpt {
	if p.withheld || !p.allowSpoilers && CompanionArtifactKind(p.question) != "" && asksWiderScope.MatchString(p.question) {
		return nil
	}
	var candidates []excerpt
	seen := map[string]bool{}
	for _, card := range cards {
		if card.Kind == "character" || card.Kind == "relation" || card.AssertionType == "interpretation" {
			continue
		}
		for _, sentence := range sourceSentences(card.Text) {
			if clean, ok := scrubCompanion("", sentence); ok && len(clean) <= 1200 && utf8.RuneCountInString(clean) >= 4 {
				sentence = clean
			} else {
				continue
			}
			if !p.relevant(card, sentence) {
				continue
			}
			key := strings.TrimRight(sentence, terminalPunctuation)
			if !seen[key] {
				seen[key] = true
				candidates = append(candidates, excerpt{Text: sentence, card: card})
			}
		}
	}
	// Match the fact itself first. Titles can provide chapter or topic context
	// for ranking, but never make an unrelated sentence eligible.
	slices.SortStableFunc(candidates, func(a, b excerpt) int {
		return matchScore(p.terms, b.Text, b.card.Title) - matchScore(p.terms, a.Text, a.card.Title)
	})
	return candidates[:min(len(candidates), 8)]
}

func (p lookupPolicy) relevant(card Card, text string) bool {
	if (p.conversational || len(p.terms) == 0 && CompanionArtifactKind(p.question) != "") && !p.public && !p.perspective && card.Kind != "web" {
		return true
	}
	if p.public && card.Kind != "web" {
		return requestedMetadata(p.question, text)
	}
	if card.Kind == "web" {
		if p.perspective {
			return false
		}
		if !p.allowSpoilers && p.public {
			return requestedMetadata(p.question, text)
		}
	}
	if card.Predicate == "world.setting" && p.tool == "get_world_knowledge" ||
		p.tool == "get_story_events" && CompanionOpening(p.question) {
		return true
	}
	if slices.ContainsFunc(p.people, func(person CharacterName) bool {
		return mentionsCharacter(strings.Join([]string{text, card.Title, card.Subject, card.Object}, " "), person)
	}) {
		return true
	}
	text = strings.ToLower(text)
	// A short term the reader used directly can stand on its own.
	if slices.ContainsFunc(p.shortTerms, func(term string) bool { return mentionsName(text, term) }) {
		return true
	}
	matches := 0
	for _, term := range p.terms {
		if strings.Contains(text, term) {
			matches++
			if utf8.RuneCountInString(term) >= 3 || matches >= 2 || len(p.terms) == 1 {
				return true
			}
		}
	}
	return false
}

var metadata = []struct {
	labels, terms []string
}{
	{[]string{"配音", "声优", "声優", "聲優"}, []string{"配音", "声优", "声優", "聲優", "voice actor", "voiced"}},
	{[]string{"导演"}, []string{"导演", "director", "directed"}},
	{[]string{"编剧", "系列构成"}, []string{"编剧", "screenwriter", "系列构成"}},
	{[]string{"作者", "原作"}, []string{"作者", "原作", "author"}},
	{[]string{"音乐", "作曲"}, []string{"配乐", "作曲", "音乐", "composer", "composed"}},
	{[]string{"动画制作", "制作公司"}, []string{"动画制作", "制作公司", "制作方", "制作团队", "制作人员"}},
	{[]string{"条目收录的开播日期", "开播日期", "上映日期", "发行日期", "首播时间"}, []string{"发行", "上映", "开播", "release", "premiere"}},
}

func includesAny(text string, terms []string) bool {
	return slices.ContainsFunc(terms, func(term string) bool { return strings.Contains(text, term) })
}

func requestedMetadata(question, text string) bool {
	label, _, _ := strings.Cut(text, "：")
	if _, castLabel, ok := strings.Cut(label, " · "); ok {
		label = castLabel
	}
	question = strings.ToLower(question)
	for _, field := range metadata {
		if slices.Contains(field.labels, label) && includesAny(question, field.terms) {
			return true
		}
	}
	return false
}

func requestsMetadata(question string) bool {
	question = strings.ToLower(question)
	for _, field := range metadata {
		if includesAny(question, field.terms) {
			return true
		}
	}
	return false
}

var publicName = regexp.MustCompile(`^[\p{L}\p{M}\p{N}・·.'’()（）/ &、-]{1,60}$`)
var catalogPath = regexp.MustCompile(`^/subject/[0-9]+(/characters)?$`)

func (p lookupPolicy) webCards(cards []Card, people []CharacterName) []Card {
	if p.perspective {
		return nil
	}
	var result []Card
	seen := map[string]bool{}
	for _, card := range cards {
		card = sanitizeWebCard(card)
		href, err := url.Parse(card.Href)
		if card.Kind != "web" || card.ID == "" || seen[card.ID] || err != nil ||
			href.Scheme != "https" || href.Host == "" || href.User != nil {
			continue
		}
		if !p.allowSpoilers {
			if href.Host != "bgm.tv" || !catalogPath.MatchString(href.Path) {
				continue
			}
			var fields []string
			lines := strings.Split(card.Text, "；")
			cast := strings.HasSuffix(href.Path, "/characters")
			allowed := map[int]string{}
			if cast {
				for _, person := range people {
					index := bestCastCredit(lines, person)
					if index >= 0 {
						key, _, _ := strings.Cut(lines[index], " · ")
						name, _, _ := strings.Cut(key, "（")
						ambiguous := slices.ContainsFunc(p.knownPeople, func(other CharacterName) bool {
							return other.Slug != person.Slug &&
								max(castNameMatch(other.Name, name), castNameMatch(other.Original, name)) >=
									max(castNameMatch(person.Name, name), castNameMatch(person.Original, name))
						})
						if !ambiguous {
							allowed[index] = person.Name
						}
					}
				}
			}
			for i, line := range lines {
				key, value, ok := strings.Cut(line, "：")
				if !ok || !requestedMetadata(p.question, line) || !publicName.MatchString(value) || scopeRules.story.MatchString(value) {
					continue
				}
				if cast {
					name := allowed[i]
					if name == "" {
						continue
					}
					key = name + " · 配音"
				}
				fields = append(fields, key+"："+value)
			}
			if len(fields) == 0 {
				continue
			}
			card = Card{ID: card.ID, Kind: "web", Title: "公开制作资料", Text: strings.Join(fields, "\n"),
				Source: "Bangumi 番组计划", Href: (&url.URL{Scheme: "https", Host: href.Host, Path: href.Path}).String(), RetrievedAt: card.RetrievedAt}
		}
		if len(p.excerpts([]Card{card})) != 0 {
			seen[card.ID] = true
			result = append(result, card)
		}
	}
	return result
}

func bestCastCredit(lines []string, person CharacterName) int {
	best, rank := -1, 0
	for i, line := range lines {
		key, _, _ := strings.Cut(line, " · ")
		name, _, _ := strings.Cut(key, "（")
		match := max(castNameMatch(person.Name, name), castNameMatch(person.Original, name))
		if match > rank {
			best, rank = i, match
		} else if match != 0 && match == rank {
			best = -1
		}
	}
	return best
}

func sourceSentences(text string) []string {
	var sentences []string
	for line := range strings.SplitSeq(text, "\n") {
		for line != "" {
			end := sentenceEnd(line, true)
			if part := strings.TrimSpace(line[:end]); part != "" {
				sentences = append(sentences, part)
			}
			line = line[end:]
		}
	}
	return sentences
}
