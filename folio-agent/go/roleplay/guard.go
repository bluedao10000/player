package roleplay

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"
)

// These are the only reasons a generated reply may be withheld from the reader.
// Meaning, tone, attribution and factual accuracy belong in evals, never here.
var (
	ErrReplyEmpty        = errors.New("roleplay reply is empty")
	ErrReplyTooLong      = errors.New("roleplay reply is too long")
	ErrReplyCopiesSample = errors.New("roleplay reply copied private voice material")
)

const (
	maxLineRunes = 2400
	// Shorter samples are everyday phrases that a character may say by chance.
	minCopiedSampleRunes = 8
)

func checkLine(line string, samples []string) error {
	switch {
	case line == "":
		return ErrReplyEmpty
	case utf8.RuneCountInString(line) > maxLineRunes:
		return ErrReplyTooLong
	case copiesVoiceSample(line, samples):
		return ErrReplyCopiesSample
	}
	return nil
}

func copiesVoiceSample(text string, samples []string) bool {
	text = normalizeSample(text)
	for _, sample := range samples {
		sample = normalizeSample(sample)
		if utf8.RuneCountInString(sample) >= minCopiedSampleRunes && strings.Contains(text, sample) {
			return true
		}
	}
	return false
}

// generateReply rewrites once after a hard violation. Provider failures are not retried.
func generateReply(ctx context.Context, model Model, instructions, prompt, locale string, samples, recentCues []string) (reply, error) {
	attempt := func(instructions string) (reply, error) {
		if err := ctx.Err(); err != nil {
			return reply{}, err
		}
		raw, err := model.Roleplay(ctx, instructions, prompt)
		if canceled := ctx.Err(); canceled != nil {
			return reply{}, canceled
		}
		if err != nil {
			return reply{}, err
		}
		return parseReply(raw, samples, recentCues)
	}
	r, err := attempt(instructions)
	guidance := rewriteGuidance(err, locale)
	if guidance == "" {
		return r, err
	}
	return attempt(instructions + "\n" + guidance)
}

func rewriteGuidance(err error, locale string) string {
	zh := locale == "zh-CN"
	// Only direct guard errors are retryable. A joined error can also
	// report a failure recording the provider receipt.
	switch err {
	case ErrReplyEmpty:
		if zh {
			return "上一次输出没有台词。重写一次，line 必须有内容。"
		}
		return "The previous output had no spoken line. Rewrite it with a non-empty line."
	case ErrReplyTooLong:
		if zh {
			return "上一次输出太长。重写一次，只留几句口语台词。"
		}
		return "The previous output was too long. Rewrite it as a few spoken sentences."
	case ErrReplyCopiesSample:
		if zh {
			return "上一次输出照搬了 Voice.Samples。重写一次，换成自己的说法。"
		}
		return "The previous output copied Voice.Samples. Rewrite it in fresh words."
	}
	return ""
}
