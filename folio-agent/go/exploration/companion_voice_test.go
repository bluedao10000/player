package exploration

import (
	"strings"
	"testing"
)

func TestCompanionParserEmitsPartialWordsAndKeepsNaturalText(t *testing.T) {
	var preview strings.Builder
	updates := 0
	parser := streamParser{lineStart: true, sources: []Card{{ID: "scene/c1"}}, preview: func(s string, offset int) error {
		if offset != preview.Len() {
			t.Fatalf("wrong byte offset %d", offset)
		}
		preview.WriteString(s)
		return nil
	}, paragraphEnd: func(_ string, cards []Card, update CompanionUpdate) error {
		updates++
		if len(cards) != 1 || len(update.Bindings) != 1 || update.Bindings[0].Paragraph != 1 || update.Bindings[0].CardIDs[0] != "scene/c1" {
			t.Fatalf("bindings=%+v cards=%+v", update, cards)
		}
		return nil
	}}
	half := "猫"
	for _, part := range []string{half[:2], half[2:], "猫那眼", "，我笑了！〔", "c1〕\n", "\n没图也照聊〔c500〕。\n[[FOL", "LOWUPS]]", "\n她最后为什么回头？\n"} {
		if err := parser.consume(part, false); err != nil {
			t.Fatal(err)
		}
		if part == "猫那眼" && preview.String() != "猫猫那眼" {
			t.Fatalf("preview held an incomplete sentence: %q", preview.String())
		}
	}
	if err := parser.consume("", true); err != nil {
		t.Fatal(err)
	}
	if updates != 1 || preview.String() != "猫猫那眼，我笑了！\n\n没图也照聊。\n" || len(parser.followUps(nil, func(string) bool { return true })) != 1 {
		t.Fatalf("answer=%q updates=%d followups=%v", preview.String(), updates, parser.followUps(nil, func(string) bool { return true }))
	}
}

func TestCompanionParserBindsGroupedCitations(t *testing.T) {
	for _, test := range []struct {
		chunks []string
		second string
	}{
		{[]string{"看这一眼〔c1, ", "c2〕"}, "two"},
		{[]string{"看这一眼〔c1、", "c3〕"}, "three"},
	} {
		var found bool
		parser := streamParser{lineStart: true, sources: []Card{{ID: "one"}, {ID: "two"}, {ID: "three"}},
			preview: func(string, int) error { return nil },
			paragraphEnd: func(answer string, cards []Card, update CompanionUpdate) error {
				found = true
				if answer != "看这一眼" || len(cards) != 2 || len(update.Bindings) != 1 ||
					strings.Join(update.Bindings[0].CardIDs, ",") != "one,"+test.second {
					t.Fatalf("%q cards=%v bindings=%v", answer, cards, update.Bindings)
				}
				return nil
			},
		}
		for _, chunk := range test.chunks {
			if err := parser.consume(chunk, false); err != nil {
				t.Fatal(err)
			}
		}
		if err := parser.consume("", true); err != nil || !found {
			t.Fatalf("citation missing: %v", err)
		}
	}
}

func TestCompanionParserRejectsCitationsInFollowUps(t *testing.T) {
	parser := streamParser{lineStart: true}
	if err := parser.consume("[[FOLLOWUPS]]\nWhat did she see?〔c1〕", true); err != nil {
		t.Fatal(err)
	}
	if followUps := parser.followUps(nil, func(string) bool { return true }); len(followUps) != 0 {
		t.Fatalf("follow-ups with citations: %v", followUps)
	}
}

func TestInlineFollowUpsNeverReachPreview(t *testing.T) {
	for _, delimiter := range []string{followMarker, "[[followups]]"} {
		for cut := 0; cut <= len(delimiter); cut++ {
			var preview strings.Builder
			p := streamParser{preview: func(s string, _ int) error { preview.WriteString(s); return nil }}
			for _, delta := range []string{"[猫猫] 还盯着碗呢。" + delimiter[:cut], delimiter[cut:] + "她在找什么？"} {
				if err := p.consume(delta, false); err != nil {
					t.Fatal(err)
				}
			}
			if err := p.consume("", true); err != nil {
				t.Fatal(err)
			}
			if preview.String() != "[猫猫] 还盯着碗呢。" || p.answer.String() != preview.String() ||
				strings.Join(p.followUps(nil, func(string) bool { return true }), "") != "她在找什么？" {
				t.Fatalf("split %d: preview %q follow %q", cut, preview.String(), p.follow.String())
			}
		}
	}
}

func TestCasualForeshadowingPrompt(t *testing.T) {
	for _, q := range []string{"这部作品有哪些值得留意的伏笔？", "伏線", "foreshadowing"} {
		if !strings.Contains(narrativeInstructions(q), "还没揭晓") {
			t.Errorf("lost spoiler boundary for %s", q)
		}
	}
	if narrativeInstructions("猫猫也太可爱了吧") != "" {
		t.Fatal("casual reactions should not request literary analysis")
	}
}

func TestFollowUpDoesNotEchoAnswer(t *testing.T) {
	var p streamParser
	p.answer.WriteString("我倒好奇，药从哪儿来的？")
	p.follow.WriteString("药从哪儿来的？\n猫猫为什么要全买下？")
	got := p.followUps(nil, func(string) bool { return true })
	if len(got) != 1 || got[0] != "猫猫为什么要全买下？" {
		t.Fatalf("follow-ups: %q", got)
	}
}
