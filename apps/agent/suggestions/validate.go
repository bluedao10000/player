package suggestions

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	minSuggestionRunes      = 2
	maxCharacterTopicRunes  = 34
	maxSpokenLineRunes      = 44
	minPrivateLeakRunes     = 8
	nearDuplicateThreshold  = 0.62
	echoSimilarityThreshold = 0.72
)

var (
	categoryPrefixPattern = regexp.MustCompile(`^(?:[\[【(（][^\]】)）]{1,8}[\]】)）]\s*|(?:选项|方向|角度|吐槽|关心|调查|安慰|追问|打趣|玩笑|护短|回应|接话|建议)\s*[0-9一二三四]?\s*[:：]\s*|[0-9]+[.)、]\s*|[-•*]\s+)`)
	metaLeakPhrases       = []string{
		"提示词", "系统指令", "system prompt", "refids", "ref_ids", "材料编号",
		"json 数组", "json数组", "privatesubtext", "hesitation", "voice.samples",
		"作为ai", "作为 ai", "ai助手", "人设卡", "角色设定", "扮演规则",
	}
	essayPhrases = []string{
		"充分体现了", "折射出", "令人动容", "形成了鲜明对比", "性格反差或成长变化",
		"有哪些容易被忽略的细节", "最关键的选择是什么", "有什么隐含关系",
		"请分析", "如何评价", "从叙事角度", "纵观全作", "综上所述",
	}
	genericTemplates = []string{
		"是个怎样的人",
		"是什么关系",
		"主要讲什么",
		"跟着谁看最有意思",
		"第一次看可以先了解哪些背景",
		"可以介绍一下吗",
		"谁最让你意外",
		"谁嘴上说一套做的又是另一套",
		"哪两个人凑在一起最有意思",
		"我想先听听你的答案",
		"让我想想我们还有别的选择吗",
		"你为什么会这么问",
		"我想先听听你的打算",
		"如果我也在场能帮上什么忙",
		"等等你最担心的是什么",
		"你觉得怎么样",
		"你现在怎么想",
		"能多说说吗",
		"然后呢",
		"接下来怎么办",
		"发生什么事了",
		"你在想什么",
		"你怎么看",
		"有什么想法",
	}
	quietRequestPhrases = []string{
		"先别说话", "别说话", "不要说话", "不用说话", "先安静", "安静一会儿", "安静待会儿",
		"陪我待一会儿", "陪我待会儿", "让我静一静", "让我安静一会儿", "先别出声", "别出声",
		"don't talk", "do not talk", "stay quiet", "be quiet", "just sit with me", "sit in silence",
		"黙って", "静かにして", "조용히",
	}
)

// IsSilenceUtterance reports whether a character reply is pure silence (e.g. "…" or "……").
func IsSilenceUtterance(text string) bool {
	return strings.TrimFunc(text, func(r rune) bool {
		return unicode.IsSpace(r) || r == '…' || r == '.' || r == '。' || r == '—' || r == '-'
	}) == ""
}

// IsQuietRequest reports whether the reader explicitly asked for silence or the character responded with silence.
func IsQuietRequest(readerLine, characterAnswer string) bool {
	if IsSilenceUtterance(characterAnswer) {
		return true
	}
	lower := strings.ToLower(strings.TrimSpace(readerLine))
	if lower == "" {
		return false
	}
	for _, phrase := range quietRequestPhrases {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	return false
}

type validationOptions struct {
	Kind                  TaskKind
	CharacterName         string
	Materials             []Material
	EchoTargets           []string
	ForbiddenPrivateTexts []string
}

func validateCandidates(raw string, opts validationOptions) Result {
	result := Result{
		Suggestions:    []string{},
		DroppedReasons: map[string]int{},
	}
	drop := func(reason string) {
		result.DroppedReasons[reason]++
	}

	candidates, ok := parseJSONArray(raw)
	if !ok {
		drop("invalid_json")
		return result
	}
	result.RawCount = len(candidates)

	allowed := make(map[string]Material, len(opts.Materials))
	for _, m := range opts.Materials {
		allowed[m.ID] = m
	}

	maxItems := opts.Kind.MaxItems()
	maxRunes := maxSpokenLineRunes
	if opts.Kind == TaskCharacterTopics {
		maxRunes = maxCharacterTopicRunes
	}

	echoKeys := make([]string, 0, len(opts.EchoTargets))
	for _, target := range opts.EchoTargets {
		if k := normalizeKey(target); k != "" {
			echoKeys = append(echoKeys, k)
		}
	}

	privateNorms := make([]string, 0, len(opts.ForbiddenPrivateTexts))
	for _, priv := range opts.ForbiddenPrivateTexts {
		if n := normalizeKey(priv); utf8.RuneCountInString(n) >= minPrivateLeakRunes {
			privateNorms = append(privateNorms, n)
		}
	}

	seenKeys := make([]string, 0, maxItems)
	nameNorm := normalizeKey(opts.CharacterName)

	for _, cand := range candidates {
		if len(result.Items) >= maxItems {
			break
		}
		text := sanitizeCandidateText(cand.Text)
		if text == "" {
			drop("empty")
			continue
		}
		if strings.ContainsAny(text, "\r\n") || strings.ContainsAny(text, "〔〕[]") {
			drop("format")
			continue
		}
		if categoryPrefixPattern.MatchString(text) {
			drop("category_prefix")
			continue
		}
		runes := utf8.RuneCountInString(text)
		minRunes := minSuggestionRunes
		if opts.Kind == TaskCharacterTopics {
			minRunes = 4
		}
		if runes < minRunes || runes > maxRunes {
			drop("length")
			continue
		}
		if !validRefIDs(cand.RefIDs, allowed) {
			drop("invalid_ref")
			continue
		}
		if containsMetaOrEssay(text) {
			drop("meta_or_essay")
			continue
		}
		if looksLikeStageDirection(text) {
			drop("stage_direction")
			continue
		}
		if leaksPrivate(text, privateNorms) {
			drop("private_leak")
			continue
		}
		if isGenericAfterRemovingName(text, nameNorm) {
			drop("generic")
			continue
		}
		if unsupportedNumericClaim(text, cand.RefIDs, allowed) {
			drop("unsupported_number")
			continue
		}
		key := normalizeKey(text)
		if key == "" {
			drop("empty")
			continue
		}
		if echoesAny(key, echoKeys) {
			drop("echo")
			continue
		}
		if isNearDuplicate(key, seenKeys) {
			drop("duplicate")
			continue
		}
		seenKeys = append(seenKeys, key)
		cleanRefs := uniqueStrings(cand.RefIDs)
		result.Items = append(result.Items, Candidate{Text: text, RefIDs: cleanRefs})
		result.Suggestions = append(result.Suggestions, text)
	}
	if len(result.DroppedReasons) == 0 {
		result.DroppedReasons = nil
	}
	return result
}

func parseJSONArray(raw string) ([]Candidate, bool) {
	s := strings.TrimSpace(raw)
	if len(s) >= 6 && strings.HasPrefix(s, "```") && strings.HasSuffix(s, "```") {
		s = strings.TrimSpace(s[3 : len(s)-3])
		if len(s) >= 4 && strings.EqualFold(s[:4], "json") {
			s = strings.TrimSpace(s[4:])
		}
	}
	if strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") {
		var single Candidate
		if err := json.Unmarshal([]byte(s), &single); err == nil && strings.TrimSpace(single.Text) != "" {
			return []Candidate{single}, true
		}
		return nil, false
	}
	if !strings.HasPrefix(s, "[") || !strings.HasSuffix(s, "]") {
		// Some chat-completions models wrap a fenced JSON array with stray whitespace or backticks.
		start := strings.IndexByte(s, '[')
		end := strings.LastIndexByte(s, ']')
		if start < 0 || end <= start {
			return nil, false
		}
		s = strings.TrimSpace(s[start : end+1])
	}
	var out []Candidate
	if err := json.Unmarshal([]byte(s), &out); err != nil {
		return nil, false
	}
	return out, true
}

func sanitizeCandidateText(raw string) string {
	s := strings.TrimSpace(raw)
	// Strip outer quotation marks if model wrapped the entire line.
	pairs := [][2]string{{"「", "」"}, {"『", "』"}, {"“", "”"}, {`"`, `"`}}
	for _, p := range pairs {
		if strings.HasPrefix(s, p[0]) && strings.HasSuffix(s, p[1]) && len(s) > len(p[0])+len(p[1]) {
			inner := strings.TrimSpace(s[len(p[0]) : len(s)-len(p[1])])
			if !strings.Contains(inner, p[0]) && !strings.Contains(inner, p[1]) {
				s = inner
			}
		}
	}
	return strings.TrimSpace(s)
}

func validRefIDs(refs []string, allowed map[string]Material) bool {
	if len(refs) == 0 {
		return false
	}
	for _, ref := range refs {
		if _, ok := allowed[strings.TrimSpace(ref)]; !ok {
			return false
		}
	}
	return true
}

func containsMetaOrEssay(text string) bool {
	lower := strings.ToLower(text)
	for _, phrase := range metaLeakPhrases {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	for _, phrase := range essayPhrases {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	return false
}

func looksLikeStageDirection(text string) bool {
	if (strings.HasPrefix(text, "（") && strings.HasSuffix(text, "）")) ||
		(strings.HasPrefix(text, "(") && strings.HasSuffix(text, ")")) ||
		(strings.HasPrefix(text, "*") && strings.HasSuffix(text, "*")) {
		return true
	}
	return false
}

func leaksPrivate(text string, privateNorms []string) bool {
	if len(privateNorms) == 0 {
		return false
	}
	norm := normalizeKey(text)
	if norm == "" {
		return false
	}
	for _, priv := range privateNorms {
		if strings.Contains(norm, priv) {
			return true
		}
		// Check sliding 8-rune window overlap against private notes so partial leaks are also caught.
		pr := []rune(priv)
		if len(pr) >= minPrivateLeakRunes && utf8.RuneCountInString(norm) >= minPrivateLeakRunes {
			for i := 0; i+minPrivateLeakRunes <= len(pr); i++ {
				chunk := string(pr[i : i+minPrivateLeakRunes])
				if strings.Contains(norm, chunk) {
					return true
				}
			}
		}
	}
	return false
}

func isGenericAfterRemovingName(text, nameNorm string) bool {
	norm := normalizeKey(text)
	if nameNorm != "" {
		norm = strings.ReplaceAll(norm, nameNorm, "")
	}
	for _, tpl := range genericTemplates {
		if norm == tpl {
			return true
		}
	}
	return false
}

var countClaimPattern = regexp.MustCompile(`(?:第\s*[二三四五六七八九十2-9]\s*次|[三四五六七八九十3-9]\s*次)`)

// unsupportedNumericClaim ensures specific count claims (like "第三次" or "三次")
// are grounded in the referenced materials rather than hallucinated.
func unsupportedNumericClaim(text string, refs []string, allowed map[string]Material) bool {
	matches := countClaimPattern.FindAllString(text, -1)
	if len(matches) == 0 {
		return false
	}
	var corpus strings.Builder
	for _, id := range refs {
		corpus.WriteString(allowed[id].Text)
		corpus.WriteByte('\n')
	}
	refText := normalizeCounts(corpus.String())
	for _, match := range matches {
		m := normalizeCounts(match)
		if !strings.Contains(refText, m) {
			return true
		}
	}
	return false
}

func normalizeCounts(s string) string {
	replacer := strings.NewReplacer(
		" ", "", "　", "",
		"二", "2", "两", "2", "兩", "2",
		"三", "3", "四", "4", "五", "5",
		"六", "6", "七", "7", "八", "8", "九", "9", "十", "10",
	)
	return replacer.Replace(s)
}

func echoesAny(key string, echoKeys []string) bool {
	for _, target := range echoKeys {
		if key == target {
			return true
		}
		if utf8.RuneCountInString(key) >= 4 && strings.Contains(target, key) {
			return true
		}
		if bigramJaccard(key, target) >= echoSimilarityThreshold {
			return true
		}
	}
	return false
}

func isNearDuplicate(key string, seen []string) bool {
	for _, prev := range seen {
		if key == prev {
			return true
		}
		if bigramJaccard(key, prev) >= nearDuplicateThreshold {
			return true
		}
	}
	return false
}

func normalizeKey(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}

func bigramJaccard(a, b string) float64 {
	ra, rb := []rune(a), []rune(b)
	if len(ra) < 2 || len(rb) < 2 {
		if a == b {
			return 1
		}
		return 0
	}
	setA := make(map[string]struct{}, len(ra)-1)
	for i := 0; i < len(ra)-1; i++ {
		setA[string(ra[i:i+2])] = struct{}{}
	}
	setB := make(map[string]struct{}, len(rb)-1)
	inter := 0
	for i := 0; i < len(rb)-1; i++ {
		bg := string(rb[i : i+2])
		if _, dup := setB[bg]; dup {
			continue
		}
		setB[bg] = struct{}{}
		if _, ok := setA[bg]; ok {
			inter++
		}
	}
	union := len(setA) + len(setB) - inter
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

func uniqueStrings(values []string) []string {
	out := make([]string, 0, len(values))
	seen := make(map[string]bool, len(values))
	for _, v := range values {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

// MergePublicSuggestions combines optional operator-pinned lines ahead of
// model-generated lines, deduplicating and capping at max with zero metadata.
func MergePublicSuggestions(pinned, generated []string, max int) []string {
	if max <= 0 {
		return nil
	}
	out := make([]string, 0, max)
	seen := make([]string, 0, max)
	add := func(list []string) {
		for _, item := range list {
			if len(out) >= max {
				return
			}
			text := sanitizeCandidateText(item)
			if text == "" || strings.ContainsAny(text, "\r\n〔〕[]") {
				continue
			}
			key := normalizeKey(text)
			if key == "" || isNearDuplicate(key, seen) {
				continue
			}
			seen = append(seen, key)
			out = append(out, text)
		}
	}
	add(pinned)
	add(generated)
	return out
}
