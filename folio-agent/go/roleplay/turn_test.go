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

func TestVoiceStylesAndInteractionStayWithinTheScene(t *testing.T) {
	scene := Scene{
		Interaction: Emotion, CharacterName: "El",
		Voice: &Voice{Locale: "zh-CN", Samples: []VoiceSample{
			{Text: "那道门今晚给你留着。", Chapter: "ep-1", Source: "#first"},
			{Text: "嗯。", Chapter: "ep-1", Source: "#second"},
		}, Habits: []string{"具体东西上见心意"}, AvoidPhrases: []string{"加油，你可以的"}},
	}
	ctx := context.Background()
	state := State{}
	input := Input{Action: Speak, Text: "刚才那句话，你愿意再说一次吗？"}
	calls := 0
	model := ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		calls++
		if !strings.Contains(instructions, "具体东西上见心意") || strings.Contains(instructions, "#first") ||
			strings.Contains(instructions, "ep-1") || !strings.Contains(instructions, "Meet the reader's particular feeling") ||
			strings.Contains(instructions, "change the terms") || !strings.Contains(instructions, "even in a denial") ||
			strings.Contains(instructions, "express only a present hope") {
			t.Fatalf("incorrect direction or private-source projection: %s", instructions)
		}
		switch calls {
		case 1:
			if !strings.Contains(instructions, "那道门今晚给你留着") || !strings.Contains(instructions, "加油，你可以的") {
				t.Fatalf("matching locale lost sample and avoidance guidance: %s", instructions)
			}
			return "我说过，那道门、今晚给你留着。", nil
		case 2:
			return "嗯，我把门掩好。", nil
		default:
			if !strings.Contains(instructions, "in English") || strings.Contains(instructions, "那道门今晚给你留着") ||
				strings.Contains(instructions, "加油，你可以的") {
				t.Fatalf("different reply locale received original-language lines: %s", instructions)
			}
			return "I'll put it here beside us.", nil
		}
	})
	if next, err := Turn(ctx, model, scene, state, input, "zh-CN"); err == nil || len(next.Turns) != 0 {
		t.Fatalf("copied private sample accepted: %+v %v", next, err)
	}
	if _, err := Turn(ctx, model, scene, state, input, "zh-CN"); err != nil {
		t.Fatalf("reply with a commonplace syllable was blocked: %v", err)
	}
	if _, err := Turn(ctx, model, scene, state, input, "en"); err != nil || calls != 3 {
		t.Fatalf("different-locale reply failed: %v (calls %d)", err, calls)
	}
}

func TestIntrigueAndLegacyHaveDifferentDisclosureInstructions(t *testing.T) {
	for _, tc := range []struct {
		mode Interaction
		want string
	}{
		{Intrigue, "change the terms"},
		{"", "relationship in this exchange"},
	} {
		scene := Scene{Interaction: tc.mode}
		model := ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
			if !strings.Contains(instructions, tc.want) || strings.Contains(instructions, "Meet the reader's particular feeling") {
				t.Fatalf("interaction %q: %s", tc.mode, instructions)
			}
			if tc.mode == "" && strings.Contains(instructions, "change the terms") {
				t.Fatal("legacy scene got bargaining instructions by default")
			}
			return "Go on.", nil
		})
		if _, err := Turn(context.Background(), model, scene, State{}, Input{Action: Speak, Text: "Tell me."}, "en"); err != nil {
			t.Fatal(err)
		}
	}
}
