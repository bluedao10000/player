package exploration

import (
	"strings"
	"unicode"
)

// RetrievalQuestion uses the last turn only to resolve a short reference.
func RetrievalQuestion(question string, history []HistoryEntry) string {
	if len(history) == 0 || len([]rune(question)) > 42 {
		return question
	}
	lower := strings.ToLower(question)
	refersBack := asksForEvidence(question)
	for _, pointer := range []string{"他", "她", "这一下", "那一幕", "然后呢", "为什么呢", " it ", " he ", " she ", "what happened next", "why did"} {
		if strings.Contains(" "+lower+" ", pointer) {
			refersBack = true
			break
		}
	}
	if !refersBack {
		return question
	}
	prior := history[len(history)-1]
	return question + " " + compact(prior.Question, 100) + " " + compact(prior.Answer, 180)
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
