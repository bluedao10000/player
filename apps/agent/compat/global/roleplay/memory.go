package roleplay

import (
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"folio.local/apps/agent/internal/recall"
)

// Only pin a short, explicit form of address. Leave open questions and
// incidental uses like "叫我起床时记得带钥匙" to ordinary topic matching.
var addressRequest = regexp.MustCompile(`(?i)^(?:` +
	`(?:(?:别|別|不要)再?叫我[\p{Han}A-Za-z0-9·]{1,7}[，,] *)?(?:以后|以後|请|請|就|别再|別再|不要再|别|別|不要)?叫我[\p{Han}A-Za-z0-9·]{1,6}|` +
	`(?:please |just |don't |do not )?call me [\p{L}\p{N}'-]{1,24}(?: [\p{L}'-]{1,16})?|` +
	`(?:これからは)?私を[\p{L}]{1,16}と呼んで|(?:앞으로 )?나를 [\p{L}]{1,16}(?:라고|으로) 불러` +
	`)[。.!！]?$`)

func isAddressRequest(text string) bool {
	return addressRequest.MatchString(text) && !strings.Contains(text, "什么") && !strings.Contains(text, "什麼") &&
		!strings.Contains(text, "叫我起床")
}

type conversation struct {
	AddressRequest     string   `json:",omitempty"`
	EarlierReaderLines []string `json:",omitempty"`
	Dialogue           []Exchange
	Reader             string
}

// Rebuild from the accepted scene prefix, including on reroll. Only recent
// exchanges carry improvised answers. Older memories are literal reader lines.
func conversationForModel(turns []Exchange, question string) conversation {
	const recentTurns, recentRunes = 24, 6000
	out := conversation{Reader: question}
	remaining, recentStart := recentRunes, 0
	lines := make([]string, len(turns))
	haveAddress := isAddressRequest(question)
	for i := len(turns) - 1; i >= 0; i-- {
		turn := turns[i]
		if turn.Mode != Acting || turn.Action != Speak || strings.TrimSpace(turn.Text) == "" || strings.TrimSpace(turn.Answer) == "" {
			continue
		}
		if recentStart == 0 {
			cost := utf8.RuneCountInString(turn.Text) + utf8.RuneCountInString(turn.Answer)
			if len(out.Dialogue) < recentTurns && cost <= remaining {
				remaining -= cost
				// Operation identifiers stay in the stored transcript.
				out.Dialogue = append(out.Dialogue, Exchange{Input: Input{Action: Speak, Text: turn.Text}, Mode: Acting, Locale: turn.Locale, Answer: turn.Answer})
			} else {
				recentStart = i + 1
			}
		}
		if isAddressRequest(turn.Text) {
			if !haveAddress && recentStart > 0 {
				out.AddressRequest = turn.Text
			}
			haveAddress = true
			continue
		}
		lines[i] = turn.Text
	}
	slices.Reverse(out.Dialogue)
	out.EarlierReaderLines = recall.Earlier(question, lines, recentStart, 2)
	return out
}
