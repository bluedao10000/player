// Package recall selects verbatim reader lines from a caller-scoped transcript.
// It has no store, model access or authority to expand the visible conversation.
package recall

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Earlier returns at most limit older lines in transcript order. Lines from
// recent onward already appear in the prompt. They participate in deduplication
// but cannot be returned. Never truncate a quote (especially a correction).
func Earlier(question string, lines []string, recent, limit int) []string {
	if recent <= 0 || limit <= 0 {
		return nil
	}
	query := terms(question)
	if len(query) == 0 {
		return nil
	}
	type match struct{ index, score int }
	var hits []match
	key := func(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), " ")) }
	seen := map[string]bool{key(question): true}
	for i := len(lines) - 1; i >= 0; i-- {
		line := lines[i]
		if line == "" || utf8.RuneCountInString(line) > 160 {
			continue
		}
		k := key(line)
		if seen[k] {
			continue
		}
		seen[k] = true
		if i >= recent {
			continue
		}
		score := 0
		for term := range terms(line) {
			if query[term] {
				score++
			}
		}
		if score > 0 {
			hits = append(hits, match{i, score})
		}
	}
	// Reverse traversal puts the newest match first on ties.
	slices.SortStableFunc(hits, func(a, b match) int { return b.score - a.score })
	hits = hits[:min(limit, len(hits))]
	slices.SortFunc(hits, func(a, b match) int { return a.index - b.index })
	var out []string
	for _, hit := range hits {
		out = append(out, lines[hit.index])
	}
	return out
}

var recallPhrases = strings.NewReplacer(
	"你还记得", " ", "你還記得", " ", "还记得", " ", "還記得", " ", "记得", " ", "記得", " ",
)

// Whole words and adjacent CJK characters. Skip conversational filler.
func terms(s string) map[string]bool {
	terms := map[string]bool{}
	add := func(term string) {
		switch term {
		case "什么", "什麼", "怎么", "怎麼", "为什", "為什", "还是", "那个", "这个", "我的", "你的", "叫我",
			"the", "and", "you", "that", "this", "what", "when", "where", "which", "why", "how", "was", "were", "are", "did", "do", "is", "it", "to", "me", "my", "of", "in", "on", "for", "can", "remember":
			return
		}
		terms[term] = true
	}
	var previous rune
	var word []rune
	flush := func() {
		if len(word) >= 2 {
			add(string(word))
		}
		word = word[:0]
	}
	for _, r := range recallPhrases.Replace(s) {
		if r >= '！' && r <= '～' {
			r -= '！' - '!'
		}
		if unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
			flush()
			if previous != 0 {
				add(string([]rune{previous, r}))
			}
			previous = r
			continue
		}
		previous = 0
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			word = append(word, unicode.ToLower(r))
		} else {
			flush()
		}
	}
	flush()
	return terms
}
