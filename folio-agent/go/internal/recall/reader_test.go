package recall

import (
	"slices"
	"strings"
	"testing"
)

func TestEarlierSelectsIntactRelevantReaderLines(t *testing.T) {
	lines := []string{
		"船票在旧信封里。", "船、票分别放。", "先买船票。", "船票只剩一张。", "船票藏在灯下。",
		"船票" + strings.Repeat("雪", 159), "  船票只剩一张。 ",
	}
	got := Earlier("旧信封里的船票呢？", lines, 6, 2)
	if !slices.Equal(got, []string{lines[0], lines[4]}) {
		t.Fatalf("rank, recency, dedup or chronology changed: %q", got)
	}
	for _, q := range []string{"…", "为什么？", "ticket", "船"} {
		if got := Earlier(q, lines, 6, 2); len(got) != 0 {
			t.Fatalf("irrelevant history for %q: %q", q, got)
		}
	}
}

func TestEarlierMatchesWordsAndCJKWithoutCrossingBoundaries(t *testing.T) {
	for _, tc := range []struct{ question, line, noise string }{
		{"What happened to the SEAL?", "A Ｓｅａｌ broke.", "What is sealed?"},
		{"船票呢？", "两张船票", "船、票"},
		{"切符は？", "切符です。", "切。符"},
		{"편지는?", "편지를 읽어", "편 지"},
	} {
		lines := []string{tc.line, tc.noise, tc.line, tc.question}
		got := Earlier(tc.question, lines, len(lines), 2)
		if !slices.Equal(got, []string{tc.line}) {
			t.Fatalf("query %q got %q", tc.question, got)
		}
	}
}

func TestEarlierPrefersSubjectOverConversationalFiller(t *testing.T) {
	lines := []string{"车票放在窗台。", "你还记得我的红书吗？", "你还记得我的夜灯吗？"}
	if got := Earlier("你还记得我的车票吗？", lines, len(lines), 2); !slices.Equal(got, []string{lines[0]}) {
		t.Fatalf("missed subject: %q", got)
	}
}
