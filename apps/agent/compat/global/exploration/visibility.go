package exploration

import (
	"encoding/json"
	"slices"
	"strings"
	"unicode"

	"folio.local/apps/agent/companion"
)

// VisibleMembers establishes the published chapter boundary before retrieval.
func VisibleMembers(members []companion.Member, position Position) []companion.Member {
	if position.Kind == "work" {
		return members
	}
	for i, member := range members {
		if member.Chapter == position.Chapter {
			return members[:i+1]
		}
	}
	return nil
}

// Visibility holds the scope frozen for a single turn.
type Visibility struct {
	chapters         map[string]bool
	withheldRefs     map[string]bool
	withheldBlocks   map[[2]string]bool
	withheldScenes   map[[2]string]bool
	withheldText     []string
	withheldChapters map[string]bool
}

func NewVisibility(members []companion.Member, packs []companion.EpisodePack, sources map[string]companion.Source, position Position, question string, history []HistoryEntry, consent bool) Visibility {
	v := Visibility{map[string]bool{}, map[string]bool{}, map[[2]string]bool{}, map[[2]string]bool{}, nil, map[string]bool{}}
	for _, member := range members {
		v.chapters[member.Chapter] = true
	}
	thread := question
	if len(history) > 0 {
		thread += " " + history[len(history)-1].Answer
	}
	explicit := ExplicitReveal(question)
	for _, pack := range packs {
		for _, clue := range pack.EpisodeData.Body.Clues {
			reveal := questionKey(clue.CoreMysteryNote)
			if reveal == "" {
				continue
			}
			clueKey := questionKey(clue.Detail)
			matched := clueKey != "" && strings.Contains(questionKey(thread), clueKey)
			// Consent applies to the mystery in the current chapter and thread.
			if position.Kind != "work" && pack.Chapter == position.Chapter && matched && (consent || explicit) {
				continue
			}
			v.withheldText = append(v.withheldText, reveal)
			v.withheldChapters[pack.Chapter] = true
			for _, ref := range clue.SourceRefs {
				v.withheldRefs[ref] = true
				source := sources[ref]
				if source.Block != "" {
					v.withheldBlocks[[2]string{source.Chapter, source.Block}] = true
				}
				if source.Scene != "" {
					v.withheldScenes[[2]string{source.Chapter, source.Scene}] = true
				}
			}
		}
	}
	return v
}

// ExplicitReveal recognizes affirmative requests for a mystery reveal.
func ExplicitReveal(question string) bool {
	key := questionKey(question)
	return strings.Contains(key, "直接告诉我真相") || strings.HasPrefix(key, "可以剧透") ||
		strings.HasPrefix(key, "告诉我底牌") || strings.HasPrefix(key, "tellmethespoiler") ||
		strings.HasPrefix(key, "revealthemystery")
}

// RetrievalQuestion uses the last visible turn only to resolve a short reference.
func RetrievalQuestion(question string, history []HistoryEntry) string {
	if len(history) == 0 || len([]rune(question)) > 42 {
		return question
	}
	lower := strings.ToLower(question)
	for _, pointer := range []string{"他", "她", "这一下", "那一幕", "然后呢", "为什么呢", " it ", " he ", " she ", "what happened next", "why did"} {
		if strings.Contains(" "+lower+" ", pointer) {
			prior := history[len(history)-1]
			return question + " " + compact(prior.Question, 100) + " " + compact(prior.Answer, 180)
		}
	}
	return question
}

// PassageScore favors matches from the current question. The previous turn
// contributes only when the current question refers back to it.
func PassageScore(question, retrieval, text string) int {
	score := func(query string) int {
		target := questionKey(text)
		terms := []rune(questionKey(query))
		seen := map[string]bool{}
		total := 0
		for i := 1; i < len(terms); i++ {
			term := string(terms[i-1 : i+1])
			if !seen[term] && strings.Contains(target, term) {
				total++
				seen[term] = true
			}
		}
		return total
	}
	return 4*score(question) + score(retrieval)
}

func (v Visibility) Text(text string) bool {
	if len(v.withheldText) == 0 {
		return true
	}
	key := questionKey(text)
	return !slices.ContainsFunc(v.withheldText, func(hidden string) bool { return strings.Contains(key, hidden) })
}

func (v Visibility) Summary(chapter, text string) bool {
	return !v.withheldChapters[chapter] && v.Text(text)
}

func (v Visibility) Passage(chapter, block, text string) bool {
	return v.chapters[chapter] && !v.withheldBlocks[[2]string{chapter, block}] && v.Text(text)
}

func (v Visibility) Scene(chapter, scene string) bool {
	return v.chapters[chapter] && !v.withheldScenes[[2]string{chapter, scene}]
}

func (v Visibility) Source(ref string, s companion.Source) bool {
	return !v.withheldRefs[ref] && v.Text(s.Text) &&
		(s.Chapter == "" || v.Passage(s.Chapter, s.Block, s.Text) && v.Scene(s.Chapter, s.Scene))
}

// Project filters fact fields independently. A clue's safe detail can survive
// withholding its reveal and evidence target.
func (v Visibility) Project(value any, sources map[string]companion.Source) ([]byte, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var data any
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	var filter func(any)
	filter = func(node any) {
		switch n := node.(type) {
		case []any:
			for _, item := range n {
				filter(item)
			}
		case map[string]any:
			if refs, ok := n["source_refs"].([]any); ok {
				valid := make([]any, 0, len(refs))
				hiddenPosition := false
				hiddenReveal := false
				for _, ref := range refs {
					id, _ := ref.(string)
					if source, ok := sources[id]; ok {
						if v.Source(id, source) {
							valid = append(valid, id)
						} else if source.Chapter != "" && !v.chapters[source.Chapter] {
							hiddenPosition = true
						} else if v.withheldRefs[id] {
							hiddenReveal = true
						}
					}
				}
				_, clue := n["core_mystery_note"]
				if hiddenPosition || hiddenReveal && !clue {
					clear(n)
					return
				}
				n["source_refs"] = valid
				if hiddenReveal && clue {
					delete(n, "echo")
				}
			}
			for key, field := range n {
				if text, ok := field.(string); ok && !v.Text(text) {
					delete(n, key)
					continue
				}
				filter(field)
			}
		}
	}
	filter(data)
	return json.Marshal(data)
}

// questionKey ports the v2.1 follow-up comparison for punctuation, whitespace,
// case and full-width ASCII. Keep original punctuation in the displayed text.
func questionKey(question string) string {
	return strings.Map(func(r rune) rune {
		if r >= '！' && r <= '～' {
			r -= '！' - '!'
		}
		if unicode.IsPunct(r) || unicode.IsSpace(r) || !safeRune(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, question)
}
