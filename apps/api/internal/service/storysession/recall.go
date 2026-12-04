package storysession

import (
	"encoding/json"
	"sort"
	"strings"
	"unicode"
)

// Select the private memories to send across the model boundary. The database
// checkpoint and the reducer always retain the whole branch.
func recallForScene(memories map[string]Memory, question string) map[string]Memory {
	const maxEntries, maxBytes = 48, 64 << 10
	type candidate struct {
		memory Memory
		score  int
	}
	terms := func(s string) map[string]bool {
		out := map[string]bool{}
		var word []rune
		var previousHan rune
		flush := func() {
			if len(word) > 1 {
				out[string(word)] = true
			}
			word = word[:0]
		}
		for _, r := range strings.ToLower(s) {
			if unicode.Is(unicode.Han, r) {
				flush()
				if previousHan != 0 {
					out[string([]rune{previousHan, r})] = true
				}
				previousHan = r
			} else {
				previousHan = 0
				if unicode.IsLetter(r) || unicode.IsNumber(r) {
					word = append(word, r)
				} else {
					flush()
				}
			}
		}
		flush()
		return out
	}
	questionTerms := terms(question)
	buckets := map[string][]candidate{}
	for _, memory := range memories {
		score := 0
		for term := range terms(memory.Text) {
			if questionTerms[term] {
				score++
			}
		}
		if memory.Scope == "character" && memory.Subject != "" && strings.Contains(question, memory.Subject) {
			score += 8
		}
		buckets[memory.Scope] = append(buckets[memory.Scope], candidate{memory, score})
	}
	for _, rows := range buckets {
		sort.Slice(rows, func(i, j int) bool {
			if rows[i].score != rows[j].score {
				return rows[i].score > rows[j].score
			}
			if rows[i].memory.Revision != rows[j].memory.Revision {
				return rows[i].memory.Revision > rows[j].memory.Revision
			}
			return rows[i].memory.ID < rows[j].memory.ID
		})
	}
	selected := map[string]Memory{}
	size := 2 // enclosing JSON object
	for index := 0; len(selected) < maxEntries; index++ {
		remaining := false
		for _, scope := range []string{"user", "character", "session"} {
			rows := buckets[scope]
			if index >= len(rows) {
				continue
			}
			remaining = true
			memory := rows[index].memory
			encoded, _ := json.Marshal(memory)
			key, _ := json.Marshal(memory.ID)
			bytes := len(key) + len(encoded) + 2 // key, colon, value, optional comma
			if size+bytes > maxBytes {
				continue
			}
			selected[memory.ID] = memory
			size += bytes
			if len(selected) == maxEntries {
				break
			}
		}
		if !remaining {
			break
		}
	}
	return selected
}
