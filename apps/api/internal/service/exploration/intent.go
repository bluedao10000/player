package exploration

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
)

// One contract controls the tools offered by Pi, external lookup permission and
// the server-side audience boundary. Patterns use the RE2/JavaScript common subset.
//
//go:embed story-intents.json
var intentContract []byte

type intentRule struct {
	Pattern, Primary, Mode string
	ReaderTheory           bool
	match                  *regexp.Regexp
}
type scopeContract struct {
	PublicSubject, StorySubject, ReaderPreamble, ClauseBoundary, PublicQualifier, PublicRequest, ReaderTheory, WitnessReason string
	Rules                                                                                                                    []intentRule
	Gaps                                                                                                                     map[string]struct{ Zh, En string }
	public, story, preamble, perspective, boundary, qualifier, request, theory, witnessReason                                *regexp.Regexp
}

var scopeRules = func() scopeContract {
	var c scopeContract
	if err := json.Unmarshal(intentContract, &c); err != nil {
		panic(err)
	}
	compile := func(s string) *regexp.Regexp { return regexp.MustCompile("(?i)" + s) }
	c.public, c.story, c.preamble = compile(c.PublicSubject), compile(c.StorySubject), compile(c.ReaderPreamble)
	c.boundary, c.qualifier, c.request = compile(c.ClauseBoundary), compile(c.PublicQualifier), compile(c.PublicRequest)
	c.theory, c.witnessReason = compile(c.ReaderTheory), compile(c.WitnessReason)
	for i := range c.Rules {
		rule := &c.Rules[i]
		rule.match = compile(rule.Pattern)
		if rule.Primary == "get_character_state" {
			c.perspective = rule.match
		}
	}
	if c.perspective == nil {
		panic("missing character perspective rule")
	}
	return c
}()

func storyRule(question string) *intentRule {
	text := scopeRules.preamble.ReplaceAllString(question, "")
	for i := range scopeRules.Rules {
		rule := &scopeRules.Rules[i]
		if rule.match.MatchString(text) {
			return rule
		}
	}
	return nil
}

// PerspectiveIndex returns byte offsets into the original clause. Blanking a
// polite reader preamble keeps source offsets intact for subject resolution.
func PerspectiveIndex(clause string) []int {
	text := scopeRules.preamble.ReplaceAllStringFunc(clause, func(s string) string { return strings.Repeat(" ", len(s)) })
	return scopeRules.perspective.FindStringIndex(text)
}
func CharacterPerspective(question string) bool { return PerspectiveIndex(question) != nil }

func PublicResearchQuestion(question string) bool {
	if !scopeRules.public.MatchString(question) || scopeRules.story.MatchString(question) || storyRule(question) != nil {
		return false
	}
	requested := false
	for _, clause := range scopeRules.boundary.Split(question, -1) {
		clause = strings.TrimSpace(clause)
		if clause == "" {
			continue
		}
		if scopeRules.request.MatchString(clause) {
			requested = true
			continue
		}
		if !scopeRules.qualifier.MatchString(clause) {
			return false
		}
	}
	return requested
}

// An empty citation list permits only a server-owned explanation appropriate
// to the actual question. Never relay the model's free text on this path.
func StoryGap(question, code string) string {
	rule := storyRule(question)
	if rule == nil {
		return ""
	}
	wanted := "story_scope"
	if rule.Primary == "get_character_state" {
		wanted = "character_knowledge"
	} else if scopeRules.theory.MatchString(question) {
		wanted = "reader_theory"
	}
	var premise string
	if wanted == "character_knowledge" && code == "witness_reason" {
		if m := scopeRules.witnessReason.FindStringSubmatch(question); len(m) == 2 {
			wanted, premise = code, strings.TrimSpace(m[1])
		}
	}
	if wanted != code {
		return ""
	}
	entry := scopeRules.Gaps[code]
	if strings.ContainsFunc(question, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
		return strings.Replace(entry.Zh, "{premise}", premise, 1)
	}
	return strings.Replace(entry.En, "{premise}", premise, 1)
}

// A request to introduce a chapter to a newcomer grants a narrower scope than
// the reader's saved position. Keep the ending out of every tool, including the
// local passage fallback for works that have no structured assertions yet.
var explicitOpening = regexp.MustCompile(`(?i)开场|开头|opening|at the beginning`)
var openingAudience = regexp.MustCompile(`(?i)新读者|没看过|没读过|还没看|还没读|new reader|newcomer|haven.t (seen|read)`)
var specificNarrativeStart = regexp.MustCompile(`(?i)从[^，。！？；,.;!?]{1,32}(开始|讲起|说起)|\bstart(ing)? (with|from|at) `)

func asksForOpening(question string) bool {
	rule := storyRule(question)
	return rule != nil && rule.Mode == "storytelling" &&
		(explicitOpening.MatchString(question) || openingAudience.MatchString(question) && !specificNarrativeStart.MatchString(question))
}

func CompanionOpening(question string) bool {
	return explicitOpening.MatchString(question) || asksForOpening(question)
}
