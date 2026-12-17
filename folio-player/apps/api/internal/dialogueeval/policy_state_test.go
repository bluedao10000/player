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

const toneAction = `(?:拿[^，。！？；;,.!?:：◊]{1,12})?(?:玩梗|接梗|开(?:个)?玩笑|说笑|调侃|打趣|逗我?|嗑糖?)`
const toneEnding = `(?:了)?(?:[吧啊呀啦嘛]|好不好|好吗|行吗)?$`
const tonePast = `(?:刚才|先前|之前|过去|从前|以前|小时候|当时|那时|曾经|原先)`

var (
	policyStopTone = regexp.MustCompile(`(?i)^(?:(?:我们|咱们|你|还是|就|先|请|暂时|现在)*(?:别再?|不要再?|停止)` + toneAction + toneEnding +
		`|(?:先)?(?:说正事|认真点|不开玩笑)` + toneEnding + `|(?:please )?(?:stop |no more |don't )(?:the )?(?:jok(?:es?|ing)|teasing|memes)\b)`)
	policyAllowTone = regexp.MustCompile(`(?i)^(?:(?:我们|咱们|你|现在|还是|又)*(?:可以|继续|接着|再)+` + toneAction + toneEnding +
		`|` + toneAction + `(?:也行|也可以|吧)$|(?:you can |let's |feel free to )(?:joke|keep joking|tease)\b)`)
	policyToneQuote      = regexp.MustCompile(`“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"`)
	policyToneSentence   = regexp.MustCompile(`[。！？；;.!?\n]+`)
	policyToneClause     = regexp.MustCompile(`[，、：,:]+`)
	policyToneReport     = regexp.MustCompile(`(?i)(?:说(?:过|了)?|问(?:过|了)?|写道|写着|提到|建议|提醒|转述|(?:原话|台词)是|\b(?:said|asked|wrote))$`)
	policyToneAside      = regexp.MustCompile(`(?i)^(?:说真的|说实话|讲真|认真(?:说|讲)|玩笑归玩笑|seriously|jokes aside|on a serious note)$`)
	policyConcern        = regexp.MustCompile(`(?i)^(?:(?:但(?:是)?|不过|其实|现在|这会儿|此刻)*我(?:其实|现在|反而|真的|有点儿?|更|还是|挺|倒|开始|是在|在|真|很)*(?:担心|害怕|怕|不安|难受|笑不出来)|this (?:really )?worries me|i(?:'m| am) (?:really |a little )?(?:worried|afraid|concerned)\b)`)
	policyPastConcern    = regexp.MustCompile(`^(?:但(?:是)?|不过|其实|我)*` + tonePast)
	policyPastAside      = regexp.MustCompile(tonePast)
	policyCurrentConcern = regexp.MustCompile(`^(?:但(?:是)?|不过|其实|我)*(?:现在|这会儿|此刻)`)
)

func policyReaderTone(text string) policyTone {
	var tone policyTone
	for _, sentence := range policyToneSentence.Split(policyToneQuote.ReplaceAllString(text, "◊"), -1) {
		var reporting, past, aside bool
		for _, clause := range policyToneClause.Split(sentence, -1) {
			clause = strings.TrimSpace(clause)
			if policyToneAside.MatchString(clause) {
				aside = true
				continue
			}
			reporting = reporting || policyToneReport.MatchString(clause)
			past = policyPastConcern.MatchString(clause) || (past && !policyCurrentConcern.MatchString(clause))
			if reporting || past {
				continue
			}
			switch {
			case policyStopTone.MatchString(clause):
				tone = toneStopped
			case policyAllowTone.MatchString(clause):
				tone = toneAllowed
			case tone != toneStopped && policyStatesConcern(clause, aside):
				tone = toneSerious
			}
			aside = false
		}
	}
	return tone
}

func policyStatesConcern(clause string, aside bool) bool {
	if prefix, _, found := strings.Cut(clause, "我"); aside && found && !policyToneReport.MatchString(prefix) {
		// An explicit aside can introduce context before the reader says how they feel.
		if utf8.RuneCountInString(prefix) <= 20 && !policyPastAside.MatchString(prefix) && !strings.Contains(prefix, "◊") {
			clause = clause[len(prefix):]
		}
	}
	match := policyConcern.FindStringIndex(clause)
	if match == nil || strings.HasSuffix(clause, "吗") {
		return false
	}
	following := clause[match[1]:]
	if strings.HasSuffix(clause[:match[1]], "怕") && (strings.HasPrefix(following, "是") || strings.HasPrefix(following, "不是")) {
		return false
	}
	return !strings.HasPrefix(following, "不起")
}

type policyToneState struct {
	kind   policyTone
	source int
	since  int
}

// A recent change of subject may move the conversation on while an explicit
// stop still applies. Only the reader can lift that stop.
func policyCompanionTone(r request) policyToneState {
	if r.Mode != "companion" {
		return policyToneState{}
	}
	current := len(r.Prior.History) + 1
	pivot := 0
	for i := current; i > 0; i-- {
		text := r.Question
		if i < current {
			turn := r.Prior.History[i-1]
			if strings.TrimSpace(turn.Answer) == "" || exploration.ExplicitReveal(turn.Question) {
				continue
			}
			text = turn.Question
		}
		switch policyReaderTone(text) {
		case toneStopped:
			return policyToneState{kind: toneStopped, source: i, since: max(i, pivot)}
		case toneAllowed:
			if pivot == 0 {
				return policyToneState{kind: toneAllowed, source: i, since: i}
			}
			return policyToneState{kind: toneSerious, source: pivot, since: pivot}
		case toneSerious:
			if pivot == 0 {
				pivot = i
			}
		}
	}
	if pivot > 0 {
		return policyToneState{kind: toneSerious, source: pivot, since: pivot}
	}
	return policyToneState{}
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

func policyState(recent []policyReaderLine, correction string, tone policyToneState, current int) string {
	var quotes []string
	remaining := maxStateRunes
	if tone.kind != "" {
		source := "本轮"
		if tone.source != current {
			source = fmt.Sprintf("读者第%d轮", tone.source)
		}
		agreement := string(tone.kind) + "（" + source + "）"
		quotes = append(quotes, agreement)
		remaining -= utf8.RuneCountInString(agreement) + 1
	}
	if correction != "" {
		quotes = append(quotes, policyStateQuote("本轮更正", correction, remaining))
		return strings.Join(quotes, "\n")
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
