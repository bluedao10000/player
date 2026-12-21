package roleplay

import (
	"context"
	"errors"
	"strings"
)

type Verdict uint8

const (
	VerdictPass Verdict = iota
	VerdictReject
)

// VerifyInput contains the scene, the dialogue prefix, the current reader
// input, and the parsed reply under review.
type VerifyInput struct {
	Scene    Scene
	Dialogue []Exchange
	Reader   Input
	Reply    Exchange
}

type ReplyVerifier interface {
	Verify(context.Context, VerifyInput) (Verdict, error)
}

var ErrReplyVerificationFailed = errors.New("roleplay reply verification failed")

type deterministicReplyVerifier struct{}

var defaultReplyVerifier ReplyVerifier = deterministicReplyVerifier{}

func (deterministicReplyVerifier) Verify(ctx context.Context, in VerifyInput) (Verdict, error) {
	if err := ctx.Err(); err != nil {
		return VerdictReject, err
	}
	if strings.TrimSpace(in.Reply.Answer) == "" {
		return VerdictReject, ErrReplyVerificationFailed
	}
	if in.Scene.Voice != nil {
		line, cue := normalizeSample(in.Reply.Answer), normalizeSample(in.Reply.Cue)
		for _, sample := range in.Scene.Voice.Samples {
			text := normalizeSample(sample.Text)
			size := len([]rune(text))
			if (size >= 3 && (line == text || cue == text)) ||
				(size >= 6 && (strings.Contains(line, text) || strings.Contains(cue, text))) {
				return VerdictReject, ErrReplyVerificationFailed
			}
		}
	}
	if rejectsKnowledgeReplay(in.Scene.Knowledge, in.Reply) {
		return VerdictReject, ErrReplyVerificationFailed
	}
	return VerdictPass, nil
}

// rejectsKnowledgeReplay only considers a knowledge item when the reply has a
// long exact normalized overlap with it. This keeps ordinary dialogue and
// paraphrases outside the ledger check.
func rejectsKnowledgeReplay(knowledge []Knowledge, reply Exchange) bool {
	for _, item := range knowledge {
		if item.Kind != "heard" && item.Kind != "inferred" && item.Kind != "unknown" {
			continue
		}
		text := normalizeSample(item.Text)
		if len([]rune(text)) < 6 ||
			(!hasKnowledgeOverlap(text, reply.Answer) && !hasKnowledgeOverlap(text, reply.Cue)) {
			continue
		}
		replyText := reply.Answer + reply.Cue
		switch item.Kind {
		case "heard":
			if containsAny(replyText, knowledgeWitnessMarkers...) || !containsAny(replyText, knowledgeSourceMarkers...) {
				return true
			}
		case "inferred", "unknown":
			if !containsQuestion(replyText) && !containsAny(replyText, knowledgeUncertaintyMarkers...) {
				return true
			}
		}
	}
	return false
}

func hasKnowledgeOverlap(knowledge, reply string) bool {
	reply = normalizeSample(reply)
	if len([]rune(reply)) < 6 {
		return false
	}
	// Find the longest contiguous common rune sequence. A byte substring is
	// unsuitable here because normalized Chinese text is UTF-8.
	left, right := []rune(knowledge), []rune(reply)
	previous := make([]int, len(right)+1)
	longest := 0
	for _, a := range left {
		current := make([]int, len(right)+1)
		for j, b := range right {
			if a == b {
				current[j+1] = previous[j] + 1
				if current[j+1] > longest {
					longest = current[j+1]
				}
			}
		}
		previous = current
	}
	return longest >= 6
}

func containsAny(text string, markers ...string) bool {
	text = strings.ToLower(text)
	for _, marker := range markers {
		if strings.Contains(text, strings.ToLower(marker)) {
			return true
		}
	}
	return false
}

func containsQuestion(text string) bool {
	text = strings.TrimSpace(text)
	return strings.HasSuffix(text, "?") || strings.HasSuffix(text, "？") || strings.HasSuffix(text, "¿")
}

var (
	knowledgeSourceMarkers      = []string{"听说", "据说", "听闻", "传闻", "有人说", "听人说", "听见", "听到", "听过", "听来", "听来的", "heard", "told me", "they said", "according to"}
	knowledgeWitnessMarkers     = []string{"亲眼", "看见", "看到", "目睹", "亲见", "亲历", "saw", "witnessed"}
	knowledgeUncertaintyMarkers = []string{"可能", "也许", "或许", "大概", "似乎", "好像", "像是", "猜测", "不确定", "未必", "maybe", "perhaps", "might", "could", "seems", "i think", "not sure"}
)

func verifyReply(ctx context.Context, verifier ReplyVerifier, input VerifyInput) error {
	if verifier == nil {
		verifier = defaultReplyVerifier
	}
	verdict, err := verifier.Verify(ctx, input)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return err
		}
		return ErrReplyVerificationFailed
	}
	if verdict != VerdictPass {
		return ErrReplyVerificationFailed
	}
	return nil
}
