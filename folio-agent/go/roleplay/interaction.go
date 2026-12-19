package roleplay

import (
	"regexp"
	"slices"
	"strings"
)

// Only index accepted, in-window dialogue. Never copy a model's improvisation
// into scene knowledge or promote an unconfirmed reader proposal to a promise.
var (
	hypothesis  = regexp.MustCompile(`假设|假如|如果|要是|设想|倘若|假定|(?i:\b(?:suppose|what if|imagine)\b)`)
	priority    = regexp.MustCompile(`先做|先干|先救|先选|先帮|先给|先补|先处理|先从|先要|先.{0,8}还是|优先|第一步|排第一|怎么选|(?i:\b(?:first|prioriti[sz]e)\b)`)
	reason      = regexp.MustCompile(`为什么|为啥|理由|原因|凭什么|怎么想|(?i:\bwhy\b)`)
	signal      = regexp.MustCompile(`(?i)暗号|信号|示意|第[一二三四五六七八九十0-9]{1,3}[回次下]|\bsignal\b|合図|신호`)
	terms       = regexp.MustCompile(`(?i)答应|说好|约好|算数|作废|取消|收回|不算|照旧|改成|才[能可行]|只要.{1,24}就|等.{1,20}再|(?:了|后|完|过后|以后)再(?:说|谈|告诉|讲|给)|归你|你来|不离|定[金钱]|到齐|\b(promise|until|unless|instead|deal|agreed|cancel)\b|約束|약속`)
	feeling     = regexp.MustCompile(`(?i)(我|自己).{0,18}(怕|紧张|担心|难过|难受|委屈|失落|不安|心慌|高兴|开心|兴奋|尴尬|害羞|忐忑|压力|慌|没底|发怵|孤单|累了)|(?i:\bi(?:'m| am| feel) (?:scared|nervous|sad|excited|anxious))`)
	recallEvent = regexp.MustCompile(`(?i)当时|刚才说|还记得|那时|原话|说过|真的有|那天|那次|怎么.{0,4}的[？?]|\b(?:did you|remember|exact words)\b`)
	switchTopic = regexp.MustCompile(`(?i)换.{0,6}(话题|話題)|聊(点|些)(轻松|别的|好玩)|不聊.{0,8}了|换个聊法|别再说这个|change the subject|change (the )?topic|talk about something else`)
	listen      = regexp.MustCompile(`(?i)(别|不想|不要|不用|不必|无需|不需要|不求).{0,6}(建议|办法|主意|开导|教我|支招|追问|问我|再问|分析|解决)|听我说|陪我说|听我讲|让我说完|安静陪|just listen|no advice|don't ask`)
	switchTask  = regexp.MustCompile(`(?i)换(一|点)?(件事|样|种玩法|个活动)|做.{0,3}别的|干点别的|別的事|do something else|別のこと|다른 걸`)
	departing   = regexp.MustCompile(`(?i)临走|我(得|要|先)走了|告别|回头见|goodbye|before i (go|leave)|さよなら|잘 가`)
	correction  = regexp.MustCompile(`(?i)猜错|听错|说错|不准[，。]|记错|改口|收回|算错|没拦住|没人替|不再帮|反悔|got it wrong|changed my mind|聞き違|잘못 들`)
	entrusted   = regexp.MustCompile(`(?i)替你|我来接|我帮你|还记得|还给你|让我来|i remember|let me help|覚えて|기억해`)
)

// Keep an older signal and its latest count even when other terms intervene.
// The model reconciles amendments in order, including explicit cancellations.
func agreementRefs(dialogue []Exchange) []int {
	var refs []int
	signals, conditions := 0, 0
	for i := len(dialogue) - 1; i >= 0; i-- {
		line := dialogue[i].Answer
		switch {
		case signal.MatchString(line):
			if signals < 2 {
				refs = append(refs, i+1)
				signals++
			}
		case conditions < 3 && terms.MatchString(line):
			refs = append(refs, i+1)
			conditions++
		}
	}
	slices.Reverse(refs)
	return refs
}

// Describe activities rather than copying reader text into instructions.
// The general direction still applies outside these common action families.
var activities = []struct {
	name  string
	match *regexp.Regexp
}{
	{"再打听缺什么", regexp.MustCompile(`(看看|去看|问问|问清|打听|确认|先问).{0,12}(缺|需要|最急|紧缺)`)},
	{"对麦说话", regexp.MustCompile(`麦.{0,10}(念|说|留|开)|开.{0,3}麦|念给|对着话筒`)},
	{"盯住出入口", regexp.MustCompile(`(守|看|盯).{0,4}门|门.{0,5}(守|看|盯)`)},
	{"守候消息", regexp.MustCompile(`再等|等一等|等消息|继续等`)},
	{"照看纸张", regexp.MustCompile(`(扶|按|压|晾|摊).{0,6}(纸|一角)|纸.{0,5}(干|平|卷)`)},
	{"等人报价", regexp.MustCompile(`(等|让).{0,6}(问价|开价|报价|先开口)`)},
}

func (c conversation) recentActivities(change bool) []string {
	var result []string
	recent := c.Dialogue[max(0, len(c.Dialogue)-3):]
	for _, a := range activities {
		n := 0
		for _, t := range recent {
			if a.match.MatchString(t.Answer) {
				n++
			}
		}
		if n >= 2 || (change && n > 0) {
			result = append(result, a.name)
		}
	}
	return result
}

// A counted gesture can intentionally be identical. Require an earlier
// signal and a current performance, not just a reader mentioning a signal.
func (c conversation) performsSignal(line string) bool {
	if !signal.MatchString(line) {
		return false
	}
	for _, ref := range c.Agreements {
		if signal.MatchString(c.Dialogue[ref-1].Answer) {
			return true
		}
	}
	return false
}

func asked(line string) bool { return strings.ContainsAny(line, "?？") }

func (c conversation) playDirection(stage TrustStage) string {
	var hints []string
	listening, topic := listen.MatchString(c.Reader), switchTopic.MatchString(c.Reader)
	personal := feeling.MatchString(c.Reader)
	social := listening || topic || personal
	if listening {
		hints = append(hints, "若明确要求安静不说话，line 只写 …，cue 为空。否则听对方说，简短回应已说的事，不给指令、追问或重述要求。仍有明确问题就直接答。")
	}
	if topic {
		hints = append(hints, "聊对方选的新话题，别借新话题绕回原来的任务。若同时纠正了你，简短接住就转过去。")
	}
	if len(c.Dialogue) >= 2 && asked(c.Dialogue[len(c.Dialogue)-1].Answer) && asked(c.Dialogue[len(c.Dialogue)-2].Answer) {
		hints = append(hints, "刚才已经连续发问。这次先给自己的回应，让对方自由接话，不再盘问。")
	}
	if !listening && !topic && (priority.MatchString(c.Reader) || !personal && reason.MatchString(c.Reader)) {
		hints = append(hints, "接上前文已经给出的条件，直接回答每个问点。要排先后就选一项，说清第一步怎么做、为什么先做、另一项怎么办。依据不足时说明什么条件会改变选择，别把取舍推回给读者或只说再问问。")
	}
	if hypothesis.MatchString(c.Reader) || !topic && !listening && len(c.Dialogue) > 0 && hypothesis.MatchString(c.Dialogue[len(c.Dialogue)-1].Text) {
		hints = append(hints, "读者设想的处境只在假设内成立。追问时沿用尚未被更正的条件，用「如果…我会…」作决定。不可据此认定本集发生过、补出在场道具、替别人行动。")
	}
	if len(c.Agreements) > 0 {
		hints = append(hints, "Agreements 是 Dialogue 内从 1 开始的候选约定轮次，仅作本场对话线索。以最近一次双方确认的分工为准，别因新限制擅自互换，注意 Reader 的“你”就是角色。按先后核对谁答应了什么、触发条件、左右、次数及更正，撤销或已完成的不要重启。约定、示范和实际执行要分清，未确认不计次，读者复述有误要纠正。")
	}
	if len(c.Dialogue) > 0 && !social {
		hints = append(hints, "看最近几轮实际做了什么。若反复只提议、打听或等对方决定，别再换词重复。保留未变的分工，只调整受影响的部分。")
	}
	if recent := c.recentActivities(switchTask.MatchString(c.Reader)); len(recent) > 0 && !social && !departing.MatchString(c.Reader) {
		hints = append(hints, "近期涉及"+strings.Join(recent, "、")+"。除非直接追问或兑现约定，这次换个具体切入点，别再布置相同任务。")
	}
	if stage == StageOpen {
		hints = append(hints, "若心事已说过，信任可以体现在说话的分寸里，不必再剖白。只有对方想一起做事时，才主动先做自己能做的一步。不可编造过去的时长、人物或结局。")
	}
	switch {
	case departing.MatchString(c.Reader):
		hints = append(hints, "读者准备离开，用发生过的一件小事作别，不再派任务或挽留。")
	case listening || topic:
		// No task direction when the reader wants conversation.
	case switchTask.MatchString(c.Reader):
		hints = append(hints, "读者要换件事。停止刚才的活动，连换人做、换说法也不要。用你独有的互动习惯，别借同场其他人的专长。按角色本行主动带头做另一件在场能做的小事，给读者选择。")
	case correction.MatchString(c.Reader):
		hints = append(hints, "收回猜测，新信息刚听到。先调整受影响的决定或条件，分清已知和推测。利益受损或触及底线时考虑 guarded 或 sharp。")
	case entrusted.MatchString(c.Reader):
		hints = append(hints, "分清提议和已兑现的帮助。接住具体心意时可以用 warm，仍有顾虑就保留条件。")
	}
	if recallEvent.MatchString(c.Reader) && !hypothesis.MatchString(c.Reader) {
		hints = append(hints, "回忆时只认有依据的部分。读者新提的人、物、关系或动作，先核对是否有这回事，再答细节。没根据就说不知道，不肯定也不否定发生过。问到别人说的话，必须把 Knowledge 里相关的转述大意讲出来，不能只说忘了原话。cue 留空。")
	}
	if topic {
		hints = append(hints, "给出一个此刻你会选的趣味细节。用想象的口气，别给自己添加履历、去处或装备。")
	} else if personal {
		hints = append(hints, "只回应对方明说的感受，不猜对方能否表达、是否独处或受了什么待遇。用角色口气接话，不必复述指令。")
		if asked(c.Reader) && !listening {
			hints = append(hints, "这句话同时在说自己和问你。先用一句话回应对方的具体在意之处，再答问题，把两人的感受连起来。若问过去的经历，用 Knowledge 或场景证实的转折来回答，不知道具体步骤就停在那里；Dialogue 里你反复提议要做的事，不能当成做过的事，也别再拿来劝对方。没有具体经过就坦白。")
		}
	}
	if len(hints) == 0 {
		return ""
	}
	return "\n" + strings.Join(hints, "\n")
}
