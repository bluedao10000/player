package dialogueeval

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
)

const maxStateRunes = 80

type policyReaderLine struct {
	Turn int
	Text string
}

// Explicit corrections restart the short state. Earlier dialogue still remains
// available in the base prompt, where it is clearly attributed.
var policyCorrection = regexp.MustCompile(`(?i)(?:我(?:要)?(?:更正|撤回|收回|说错|记错)|(?:刚才|先前|之前).{0,16}(?:说错|记错|不算|只是|其实)|(?:其实|实际上).{0,8}(?:没|没有|不是)|(?:倒|并|可)不是|我不(?:认同|同意|认可|认[，。！？])|我(?:指的|说的|的意思)是|scratch that|take that back|i meant|actually[ ,]+i (?:didn't|did not|wasn't|was not)|^correction\b)`)

type policyTone string

const (
	toneStopped policyTone = "停梗"
	toneAllowed policyTone = "可接梗"
	toneSerious policyTone = "转入正题"
)

const toneClause = `(?:^|[，。！？;,.!?]\s*)`
const toneAction = `(?:玩梗|接梗|开(?:个)?玩笑|说笑|调侃|打趣|逗(?:我|了)|嗑(?:糖|了))`

var (
	policyStopTone = regexp.MustCompile(`(?i)` + toneClause +
		`(?:(?:我们|咱们|你|还是|就|先|请|暂时|现在)*(?:别再?|不要再?|停止)` + toneAction +
		`|(?:先)?(?:说正事|认真点)|(?:please )?(?:stop |no more |don't )(?:the )?(?:jok(?:es?|ing)|teasing|memes)\b)`)
	policyAllowTone = regexp.MustCompile(`(?i)` + toneClause +
		`(?:(?:我们|咱们|你|现在|还是|又)*(?:可以|继续|接着|再)+` + toneAction +
		`|` + toneAction + `(?:也行|也可以|吧)|(?:you can |let's |feel free to )(?:joke|keep joking|tease)\b)`)
	policySeriousConcern = regexp.MustCompile(`(?i)` + toneClause +
		`(?:(?:说真的|说实话|讲真|认真(?:说|讲)|玩笑归玩笑|不开玩笑了?)[，、:： ]*[^，。！？;,.!?]{0,20}?我(?:其实|现在|反而|真的|有点|更|还是|挺|倒|开始|真的很|很)*(?:担心|害怕|怕|不安|难受|笑不出来)` +
		`|(?:seriously|jokes aside|on a serious note)[, :]+(?:this (?:really )?worries me|i(?:'m| am) (?:really |a little )?(?:worried|afraid|concerned)))`)
	policyPastConcern = regexp.MustCompile(`刚才|先前|之前|过去|从前|以前|小时候|当时|那时|曾经|原先`)
)

func policyToneCommand(text string) policyTone {
	stop, allow := policyStopTone.FindAllStringIndex(text, -1), policyAllowTone.FindAllStringIndex(text, -1)
	if len(stop) > 0 && (len(allow) == 0 || stop[len(stop)-1][0] > allow[len(allow)-1][0]) {
		return toneStopped
	}
	if len(allow) > 0 {
		return toneAllowed
	}
	return ""
}

func policyChangesTopic(text string) bool {
	for _, match := range policySeriousConcern.FindAllString(text, -1) {
		if !policyPastConcern.MatchString(match) {
			return true
		}
	}
	return false
}

// Keep a conversational change and an explicit stop distinct. A current change
// never weakens an explicit stop, and both end when the reader reopens joking.
func policyCompanionTone(r request) (policyTone, string) {
	if r.Mode != "companion" {
		return "", ""
	}
	if tone := policyToneCommand(r.Question); tone != "" {
		return tone, "本轮"
	}
	pivotSource := ""
	if policyChangesTopic(r.Question) {
		pivotSource = "本轮"
	}
	for i := len(r.Prior.History) - 1; i >= 0; i-- {
		turn := r.Prior.History[i]
		if strings.TrimSpace(turn.Answer) == "" || exploration.ExplicitReveal(turn.Question) {
			continue
		}
		source := fmt.Sprintf("读者第%d轮", i+1)
		switch policyToneCommand(turn.Question) {
		case toneStopped:
			return toneStopped, source
		case toneAllowed:
			if pivotSource != "" {
				return toneSerious, pivotSource
			}
			return toneAllowed, source
		}
		if pivotSource == "" && policyChangesTopic(turn.Question) {
			pivotSource = source
		}
	}
	if pivotSource != "" {
		return toneSerious, pivotSource
	}
	return "", ""
}

// Only recover reader quotes carried by both the accepted session and the base
// prompt. Matching the accepted reply also drops a superseded reroll and lets
// the companion's visibility filter stay authoritative.
func policyReaderLines(r request, base map[string]json.RawMessage) ([]policyReaderLine, error) {
	type exchange struct {
		reader, reply string
		turn          int
	}
	var visible, accepted []exchange
	if r.Mode == "roleplay" {
		var dialogue []roleplay.Exchange
		if raw := base["Dialogue"]; raw != nil {
			if err := json.Unmarshal(raw, &dialogue); err != nil {
				return nil, fmt.Errorf("invalid base role dialogue: %w", err)
			}
		}
		for _, x := range dialogue {
			visible = append(visible, exchange{reader: x.Text, reply: x.Answer})
		}
		for i, x := range r.Prior.Role.Turns {
			if x.Mode == roleplay.Acting && x.Action == roleplay.Speak && strings.TrimSpace(x.Text) != "" && strings.TrimSpace(x.Answer) != "" {
				accepted = append(accepted, exchange{reader: x.Text, reply: x.Answer, turn: i + 1})
			}
		}
	} else {
		var history []exploration.HistoryEntry
		if raw := base["history"]; raw != nil {
			if err := json.Unmarshal(raw, &history); err != nil {
				return nil, fmt.Errorf("invalid base companion history: %w", err)
			}
		}
		for _, x := range history {
			visible = append(visible, exchange{reader: x.Question, reply: x.Answer})
		}
		for i, x := range r.Prior.History {
			if strings.TrimSpace(x.Question) != "" && strings.TrimSpace(x.Answer) != "" {
				accepted = append(accepted, exchange{reader: x.Question, reply: x.Answer, turn: i + 1})
			}
		}
	}
	var lines []policyReaderLine
	at := len(accepted) - 1
	for i := len(visible) - 1; i >= 0; i-- {
		v := visible[i]
		if strings.TrimSpace(v.reader) == "" || strings.TrimSpace(v.reply) == "" {
			continue
		}
		for j := at; j >= 0; j-- {
			a := accepted[j]
			matches := v.reader == a.reader && v.reply == a.reply
			if r.Mode == "companion" {
				matches = policyVisibleExcerpt(v.reader, a.reader) && policyVisibleExcerpt(v.reply, a.reply)
			}
			if matches {
				lines = append(lines, policyReaderLine{Turn: a.turn, Text: v.reader})
				at = j - 1
				break
			}
		}
	}
	return lines, nil
}

func policyVisibleExcerpt(visible, accepted string) bool {
	accepted = strings.Join(strings.Fields(accepted), " ")
	if visible == accepted {
		return true
	}
	prefix, clipped := strings.CutSuffix(visible, "…")
	return clipped && len(prefix) != 0 && strings.HasPrefix(accepted, prefix)
}

func policyRecentLines(lines []policyReaderLine, current string) ([]policyReaderLine, string) {
	if policyCorrection.MatchString(current) {
		return nil, current
	}
	var recent []policyReaderLine
	for _, line := range lines {
		recent = append(recent, line)
		if len(recent) == 2 || policyCorrection.MatchString(line.Text) {
			break
		}
	}
	return recent, ""
}

func policyState(recent []policyReaderLine, correction string, tone policyTone, toneSource string) string {
	var quotes []string
	remaining := maxStateRunes
	if tone != "" {
		agreement := string(tone) + "（" + toneSource + "）"
		quotes = append(quotes, agreement)
		remaining -= utf8.RuneCountInString(agreement) + 1
	}
	if correction != "" {
		quotes = append(quotes, policyStateQuote("本轮更正", correction, remaining))
		return strings.Join(quotes, "\n")
	}
	if tone == toneSerious {
		if toneSource == "本轮" {
			return strings.Join(quotes, "\n")
		}
		for i, line := range recent {
			if policyChangesTopic(line.Text) {
				recent = recent[:i+1]
				break
			}
		}
	}
	for i, line := range recent {
		// Reserve enough room for both excerpts when both survive the correction.
		limit := remaining / (len(recent) - i)
		quote := policyStateQuote(fmt.Sprintf("读者第%d轮", line.Turn), line.Text, limit)
		quotes = append(quotes, quote)
		remaining -= utf8.RuneCountInString(quote) + 1
	}
	return strings.Join(quotes, "\n")
}

func policyStateQuote(label, text string, budget int) string {
	prefix, suffix := label+"「", "」"
	limit := budget - utf8.RuneCountInString(prefix+suffix)
	runes := []rune(strings.Join(strings.Fields(text), " "))
	if len(runes) > limit {
		return prefix + strings.TrimSpace(string(runes[:limit-1])) + "…" + suffix
	}
	return prefix + string(runes) + suffix
}
