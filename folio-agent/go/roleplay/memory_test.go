package roleplay

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func spokenTurn(text, answer string) Exchange {
	return Exchange{Input: Input{ID: "private-turn-id", Action: Speak, Text: text}, Mode: Acting, Answer: answer, Locale: "zh-CN"}
}

func TestRecallReplaysOnlyAcceptedSpeechFromThisScene(t *testing.T) {
	turns := []Exchange{
		spokenTurn("叫我阿棠。", "好。"),
		spokenTurn("以后叫我小满。", "好。"),
		spokenTurn("船票夹在蓝色的书里。", "旧即兴台词"),
		{Input: Input{Action: Speak, Text: "船票场外核实"}, Mode: "checking", Answer: "核实结果"},
		{Input: Input{Action: "predict", Text: "船票场外预测"}, Mode: "analysis", Answer: "预测内容"},
		{Input: Input{Action: "resume", Text: "船票恢复事件"}, Mode: Acting, Answer: "恢复"},
		spokenTurn("船票未完成", ""),
	}
	for i := range 24 {
		turns = append(turns, spokenTurn(fmt.Sprintf("第%d次敲门", i), "嗯。"))
	}
	state := State{Mode: Acting, Turns: turns}
	before := slices.Clone(turns)
	calls := 0
	model := ModelFunc(func(_ context.Context, instructions, data string) (string, error) {
		calls++
		var got conversation
		if err := json.Unmarshal([]byte(data), &got); err != nil {
			t.Fatal(err)
		}
		if got.AddressRequest != turns[1].Text || !slices.Equal(got.EarlierReaderLines, []string{turns[2].Text}) ||
			len(got.Dialogue) != 24 || got.Dialogue[0].Text != "第0次敲门" || got.Dialogue[23].Text != "第23次敲门" ||
			got.Reader != "阿棠的船票放哪儿了？" || !strings.Contains(instructions, "EarlierReaderLines") {
			t.Fatalf("unexpected dialogue projection: %s", data)
		}
		for _, bad := range []string{"private-", "场外", "未完成", "旧即兴台词", "恢复", "叫我阿棠", "rerollId"} {
			if strings.Contains(data, bad) {
				t.Errorf("recalled %q", bad)
			}
		}
		return "蓝色的书，还在吗？", nil
	})
	next, err := Turn(context.Background(), model, Scene{}, state, Input{Action: Speak, Text: "阿棠的船票放哪儿了？"}, "zh-CN")
	if err != nil || calls != 1 || !reflect.DeepEqual(next.Turns[:len(before)], before) || !reflect.DeepEqual(state.Turns, before) {
		t.Fatalf("transcript changed or extra model call: calls=%d err=%v", calls, err)
	}
	if got := conversationForModel(nil, "船票呢？"); got.AddressRequest != "" || len(got.EarlierReaderLines) != 0 || len(got.Dialogue) != 0 {
		t.Fatal("another session inherited memory")
	}
}

func TestRecentCorrectionAndWholeTurnBudget(t *testing.T) {
	long := spokenTurn(strings.Repeat("雨", 1500), strings.Repeat("雪", 2400))
	turns := []Exchange{spokenTurn("Call me Mara.", "OK."), long, long}
	got := conversationForModel(turns, "Call me Mei.")
	if got.AddressRequest != "" || len(got.EarlierReaderLines) != 0 || len(got.Dialogue) != 1 || got.Dialogue[0].Text != long.Text || got.Dialogue[0].Answer != long.Answer {
		t.Fatalf("old address or split exchanges in prompt: %+v", got)
	}
	turns = append(turns, spokenTurn("Don't call me Mara.", "OK."))
	if got := conversationForModel(turns, "Mara?"); got.AddressRequest != "" || len(got.EarlierReaderLines) != 0 || len(got.Dialogue) != 2 {
		t.Fatal("old address survived a newer instruction")
	}
}

func TestAddressChangeSurvivesAQuestionAndUnrelatedDialogue(t *testing.T) {
	for _, tc := range []struct{ name, question string }{
		{"以后叫我小满。", "叫我什么来着？"},
		{"别再叫我阿棠了，以后叫我小满。", "我之前怎么说的？"},
		{"Call me Mara.", "What do you call me?"},
		{"私をミナと呼んで。", "名前は？"},
		{"나를 민이라고 불러.", "어떻게 부르지?"},
	} {
		turns := []Exchange{spokenTurn("叫我阿棠。", "好。"), spokenTurn(tc.name, "好。"), spokenTurn("叫我起床时记得带钥匙。", "好。")}
		for range 25 {
			turns = append(turns, spokenTurn("…", "…"))
		}
		got := conversationForModel(turns, tc.question)
		if got.AddressRequest != tc.name || len(got.EarlierReaderLines) != 0 {
			t.Fatalf("address for %s: %q / %q", tc.question, got.AddressRequest, got.EarlierReaderLines)
		}
	}
}

func TestRecentCuesUseThreeTurnsInsteadOfThreeNonemptyActions(t *testing.T) {
	var turns []Exchange
	for _, cue := range []string{"旧动作不可见", "抬起手腕", "", "目光停在窗边"} {
		turn := spokenTurn("刚才呢？", "没什么。")
		turn.Cue, turn.Mood = cue, MoodGuarded
		turns = append(turns, turn)
	}
	turns[0].Answer = "这就是我们的暗号。"
	turns = append(turns, spokenTurn("没收到回复。", ""))
	got := conversationForModel(turns, "是吗？")
	if !slices.Equal(got.RecentCues, []string{"抬起手腕", "目光停在窗边"}) ||
		got.Dialogue[0].Answer != turns[0].Answer || got.Dialogue[0].Cue != "" || got.Dialogue[0].Mood != "" || got.Dialogue[1].Mood != MoodGuarded {
		t.Fatalf("unexpected performance history: %+v", got)
	}
	r, err := parseReply(`{"mood":"warm","cue":"目光，停在窗边。","line":"嗯。"}`, nil, got.RecentCues)
	if err != nil || r.Cue != "" || r.Line != "嗯。" {
		t.Fatalf("repeated action: %+v (%v)", r, err)
	}
}
