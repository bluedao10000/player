package roleplay

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestTurnSeparatesPerspectiveAndPausedModes(t *testing.T) {
	scene := Scene{
		CharacterName: "姐姐", ReaderIdentity: "弟弟", Goal: "悄悄离开", Hesitation: "害怕被留下",
		Knowledge:   []Knowledge{{Kind: "witnessed", Text: "刚把鞋提到门外"}, {Kind: "unknown", Text: "两张车票"}},
		Evidence:    []Evidence{{Label: "观众镜头", Quote: "弟弟拿着两张车票"}},
		Predictions: []Prediction{{Title: "她可能会追回车票"}},
	}
	var calls []string
	model := ModelFunc(func(_ context.Context, instructions string, data string) (string, error) {
		calls = append(calls, instructions+"\n"+data)
		if strings.Contains(instructions, "车票") || strings.Contains(instructions, "观众镜头") ||
			!strings.Contains(instructions, "刚把鞋提到门外") || !strings.Contains(instructions, "弟弟") {
			t.Errorf("wrong character projection: %s", instructions)
		}
		return "我怕你拦。", nil
	})
	ctx := context.Background()
	state := State{}
	submit := func(input Input, mode Mode) {
		t.Helper()
		var err error
		state, err = Turn(ctx, model, scene, state, input, "zh-CN")
		if err != nil || state.Mode != mode {
			t.Fatalf("turn=%+v state=%+v err=%v", input, state, err)
		}
	}
	submit(Input{Action: Speak, Text: "你答应过叫醒我的。"}, Acting)
	submit(Input{Action: Speak, Text: "你就是怕我拦你。"}, Acting)
	submit(Input{Action: Speak, Text: "我醒着。我拿着两张车票。"}, Acting)
	submit(Input{Action: Speak, Text: "别道歉。"}, Acting)
	if len(calls) != 4 || strings.Contains(calls[1], "车票") || !strings.Contains(calls[2], "我拿着两张车票") ||
		!strings.Contains(calls[3], "两张车票") || !strings.Contains(calls[3], "你就是怕我拦你") {
		t.Fatalf("wrong memory across turns: %q", calls)
	}
	submit(Input{Action: Speak, Text: "给我看依据"}, Checking)
	if _, err := Turn(ctx, model, scene, state, Input{Action: Speak, Text: "那你告诉我以后吧"}, "zh-CN"); !errors.Is(err, ErrPaused) {
		t.Fatalf("acting while paused: %v", err)
	}
	submit(Input{Action: Predict}, Analysis)
	submit(Input{Action: Resume}, Acting)
	submit(Input{Action: Speak, Text: "到这里吧。"}, Ended)
	if len(calls) != 4 {
		t.Fatalf("outside-scene actions called the model %d times", len(calls)-4)
	}
}
