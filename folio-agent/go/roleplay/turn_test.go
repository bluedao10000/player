package roleplay

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestSpokenHistorySurvivesAsideAndCorrection(t *testing.T) {
	ctx := context.Background()
	scene := Scene{
		CharacterName: "录音师", Interaction: Emotion, Situation: "桌上摆着一台旧录音机。",
		Knowledge: []Knowledge{
			{Kind: "witnessed", Text: "早班总在带盒边角写日期。"},
			{Kind: "unknown", Text: "观众独知的停播计划"},
		},
		Evidence:    []Evidence{{Quote: "证据中的观众镜头"}},
		Predictions: []Prediction{{Title: "只在场外展示的预测"}},
	}
	dialogue := []struct{ reader, character string }{
		{"录音还来得及吗？", "录音机先不按。"},
		{"盒上有个日期。", "字挤在边角。这是早班的。"},
		{"等我说完。", "嗯。"},
		{"我不是来录音的。刚才问的是这盘带。", "这盘？听到哪一秒了？"},
		{"我没有听过，只见过这个盒子。", "盒上的日期我认得，带里的声我没听过。"},
		{"别说话，听一会儿。", "……"},
		{"我已经说完了……能不能跟我说句你自己想说的话？", "我想留下这盘带。早班写字总挤着边，我可认得。"},
		{"明天是不是会停播？", "今天这盘，连片头都还没听见。"},
	}
	calls := 0
	model := ModelFunc(func(_ context.Context, instructions, data string) (string, error) {
		var prompt struct {
			Dialogue []Exchange
			Reader   string
		}
		if err := json.Unmarshal([]byte(data), &prompt); err != nil {
			t.Fatal(err)
		}
		if calls >= len(dialogue) || len(prompt.Dialogue) != calls || prompt.Reader != dialogue[calls].reader {
			t.Fatalf("spoken history or current reader line changed: %+v", prompt)
		}
		for i, turn := range prompt.Dialogue {
			if turn.Action != Speak || turn.Mode != Acting || turn.Locale != "zh-CN" ||
				turn.Text != dialogue[i].reader || turn.Answer != dialogue[i].character {
				t.Fatalf("aside or rewritten line reached the spoken history: %+v", turn)
			}
		}
		for _, phrase := range []string{
			"first-person reply in Simplified Chinese", "用这个人当下会脱口说出来的话", "早班总在带盒边角写日期",
			"reply only with …", "For a claimed future, stay with the live scene",
			"Treat what the reader reports seeing as their account.",
		} {
			if !strings.Contains(instructions, phrase) {
				t.Errorf("model lost language, context, or a reply boundary on spoken turn %d: %s", calls+1, phrase)
			}
		}
		for _, phrase := range []string{"观众独知的停播计划", "证据中的观众镜头", "只在场外展示的预测"} {
			if strings.Contains(instructions+"\n"+data, phrase) {
				t.Errorf("model received out-of-scene material: %s", phrase)
			}
		}
		answer := dialogue[calls].character
		calls++
		return answer, nil
	})

	state := State{}
	submit := func(input Input, mode Mode) {
		t.Helper()
		var err error
		state, err = Turn(ctx, model, scene, state, input, "zh-CN")
		if err != nil || state.Mode != mode {
			t.Fatalf("turn=%+v state=%+v err=%v", input, state, err)
		}
		record := state.Turns[len(state.Turns)-1]
		if record.Input != input || record.Mode != mode || record.Locale != "zh-CN" {
			t.Fatalf("wrong history record for %+v: %+v", input, record)
		}
		if (mode != Acting || input.Action != Speak) && record.Answer != "" {
			t.Fatalf("an aside or resume recorded dialogue: %+v", record)
		}
	}
	for i, line := range dialogue {
		if i == 3 {
			submit(Input{Action: Speak, Text: "给我看依据。"}, Checking)
			submit(Input{Action: Resume}, Acting)
		}
		if i == 5 {
			submit(Input{Action: Predict}, Analysis)
			submit(Input{Action: Resume}, Acting)
		}
		submit(Input{Action: Speak, Text: line.reader}, Acting)
		if answer := state.Turns[len(state.Turns)-1].Answer; answer != line.character {
			t.Fatalf("spoken turn %d recorded %q, want %q", i+1, answer, line.character)
		}
	}
	if calls != len(dialogue) || len(state.Turns) != len(dialogue)+4 {
		t.Fatalf("expected one model call per spoken turn, got %d calls and %d state events", calls, len(state.Turns))
	}
	stored, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	for _, phrase := range []string{"早班总在带盒边角写日期", "观众独知的停播计划", "证据中的观众镜头", "只在场外展示的预测", "Scene JSON"} {
		if strings.Contains(string(stored), phrase) {
			t.Errorf("state contains model-only material: %s", phrase)
		}
	}

	for locale, language := range map[string]string{"en": "English", "ja": "Japanese", "ko": "Korean"} {
		localeModel := ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
			if !strings.Contains(instructions, "first-person reply in "+language) ||
				strings.Contains(instructions, "用这个人当下会脱口说出来的话") {
				t.Errorf("incorrect language guidance for %s", locale)
			}
			return "…", nil
		})
		if _, err := Turn(ctx, localeModel, scene, state, Input{Action: Speak, Text: "…"}, locale); err != nil {
			t.Fatal(err)
		}
	}
}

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
