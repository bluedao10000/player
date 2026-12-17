package roleplay

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

type TrustStage string

const (
	StageGuarded  TrustStage = "guarded"
	StageWavering TrustStage = "wavering"
	StageOpen     TrustStage = "open"
)

// Match the entire normalized command. A specific observation alongside
// pressure still counts, e.g. "快说，药碾上怎么有血？".
var pressureOnly = regexp.MustCompile(`^(?:` +
	`(?:你|请|给我|现在|马上|立刻|赶紧|快点?|老实点?|赶快|到底|全部|都|把话|把事情|把真相|把一切)*` +
	`(?:说(?:出来|清楚|实话|真话|吧)?|交代(?:清楚)?|坦白(?:从宽)?|告诉我(?:真相|实话)?|回答我|招了?|继续|快点|` +
	`别再?(?:装了?|装傻了?|废话|隐瞒了?|磨蹭|绕弯子|卖关子|撒谎了?))[呀啊吧呢啦了嘛]*|` +
	`(?:please)?(?:tellme(?:thetruth)?|spillit|confess|talk|hurryup|speak)(?:now)?)+$`)

func effectiveSpeech(scene Scene, text string) bool {
	key := normalizeSample(text)
	n := utf8.RuneCountInString(key)
	if n < 2 || strings.Trim(key, "嗯啊哦呃哈呵") == "" || (scene.Interaction == Intrigue && pressureOnly.MatchString(key)) {
		return false
	}
	if n >= 4 {
		return true
	}
	// Short offers of support and concrete references can still be specific.
	switch key {
	case "我陪你", "我懂你", "我信你", "有我在", "我在听":
		return true
	}
	detail := strings.TrimRight(key, "呢吗啊呀")
	return utf8.RuneCountInString(detail) >= 2 &&
		(strings.Contains(scene.Situation, detail) || strings.Contains(scene.Opening, detail))
}

// Rebuild from accepted speech, including legacy exchanges without a stage.
// A recorded stage is a floor. Rerolls supply only the prefix before the target.
func trustStage(scene Scene, turns []Exchange, question string) TrustStage {
	unlock := scene.UnlockTurns
	if unlock < 3 {
		unlock = 4
	}
	count := 0
	if effectiveSpeech(scene, question) {
		count++
	}
	stage := StageGuarded
	for i := len(turns) - 1; i >= 0; i-- {
		turn := turns[i]
		if !turn.acceptedSpeech() {
			continue
		}
		if turn.Stage == StageOpen {
			return StageOpen
		}
		if turn.Stage == StageWavering {
			stage = StageWavering
		}
		if effectiveSpeech(scene, turn.Text) {
			count++
			if count >= unlock {
				return StageOpen
			}
		}
	}
	if count >= 2 {
		return StageWavering
	}
	return stage
}

// Opening up permits disclosure. Whether this particular exchange warrants
// it still depends on the reader's contribution and the character's judgment.
func openDirection(scene Scene, question string) string {
	if !effectiveSpeech(scene, question) {
		return "本轮不透露新的顾虑，保持已有的信任，自然回应眼前这一句。"
	}
	direction := "Hesitation 仅供判断，不是本轮要说的内容。信任可以只表现为一个决定、请求、条件或改口。问眼前的小事就只答小事。只有本轮确实触及顾虑时，才可按性格透露一点，最多一个新事实。已经说过的不再解释，不宣告自己终于愿意坦白。"
	switch scene.Interaction {
	case Intrigue:
		direction += "博弈中，只有对方给出可用的新事实、实际承担风险或兑现承诺，才可作相应让步。口头提议不算兑现，能谈条件就先谈条件。"
	case Emotion:
		direction += "只有对方接住此前的情绪、尊重过你的回避或给予具体陪伴，才可分享相应心事。泛泛邀请或猜中一句不够。"
	}
	return direction
}
