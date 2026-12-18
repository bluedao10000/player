package exploration

import (
	"strings"
	"testing"
)

func TestShortEvidenceQuestionRecallsClaimForRanking(t *testing.T) {
	history := []HistoryEntry{{Question: "玛蒂娜躲在哪里？", Answer: "她把自己关在家里。"}}
	q := "依据呢？"
	lookup := RetrievalQuestion(q, history)
	if PassageScore(q, lookup, "她把自己关在家里。") <= PassageScore(q, lookup, "莉莉的计划。") {
		t.Fatal(lookup)
	}
	if RetrievalQuestion("莉莉的计划呢？", history) != "莉莉的计划呢？" {
		t.Fatal("unrelated turn inherited the claim")
	}
}

func TestFollowUpsDeduplicateBeforeTakingTwo(t *testing.T) {
	var parser streamParser
	parser.follow.WriteString("  Ｗｈａｔ happened?\nWhat happened!\nWhat did she see?\nWho was there?\nWhat came next?")
	got := parser.followUps([]string{"What happened?"})
	if strings.Join(got, "|") != "What did she see?|Who was there?" {
		t.Fatal(got)
	}
}
