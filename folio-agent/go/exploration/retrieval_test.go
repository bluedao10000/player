package exploration

import (
	"strings"
	"testing"
)

func TestFollowUpsDeduplicateBeforeTakingTwo(t *testing.T) {
	var parser streamParser
	parser.follow.WriteString("  Ｗｈａｔ happened?\nWhat happened!\nWhat did she see?\nWho was there?\nWhat came next?")
	got := parser.followUps([]string{"What happened?"})
	if strings.Join(got, "|") != "What did she see?|Who was there?" {
		t.Fatal(got)
	}
}
