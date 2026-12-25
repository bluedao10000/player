package roleplay

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"unicode"
)

func TestSpokenHistorySurvivesCorrection(t *testing.T) {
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
			"简体中文第一人称", "Disposition", "InteractionHabits", "Voice.Samples", "早班总在带盒边角写日期",
			"line 只写 …", "RecentCues", "heard", "inferred",
		} {
			if !strings.Contains(instructions, phrase) {
				t.Errorf("model lost language, context, or a reply boundary on spoken turn %d: %s", calls+1, phrase)
			}
		}
		for _, phrase := range []string{"剧透", "spoiler", "claimed future", "观众独知的停播计划", "证据中的观众镜头", "只在场外展示的预测"} {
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
		submit(Input{Action: Speak, Text: line.reader}, Acting)
		if answer := state.Turns[len(state.Turns)-1].Answer; answer != line.character {
			t.Fatalf("spoken turn %d recorded %q, want %q", i+1, answer, line.character)
		}
	}
	if calls != len(dialogue) || len(state.Turns) != len(dialogue) {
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
				!strings.Contains(instructions, "Voice.Samples") || !strings.Contains(instructions, "…") {
				t.Errorf("incorrect language guidance for %s", locale)
			}
			return "…", nil
		})
		if _, err := Turn(ctx, localeModel, scene, state, Input{Action: Speak, Text: "…"}, locale); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTurnPreservesPerspectiveWhenChallenged(t *testing.T) {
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
	for _, line := range []string{"给我看依据", "这是正片？", "这是编的！", "原台词是什么？", "原作台词呢？"} {
		submit(Input{Action: Speak, Text: line}, Acting)
		if !strings.Contains(calls[len(calls)-1], line) {
			t.Fatalf("reader challenge did not reach character: %s", line)
		}
	}
	for _, oldMode := range []Mode{"checking", "analysis"} {
		state.Mode = oldMode
		submit(Input{Action: Speak, Text: "那你告诉我以后吧"}, Acting)
	}
	submit(Input{Action: Speak, Text: "到这里吧。"}, Ended)
	if _, err := Turn(ctx, model, scene, state, Input{Action: Speak, Text: "等等"}, "zh-CN"); !errors.Is(err, ErrEnded) || len(calls) != 11 {
		t.Fatalf("ended chat should stay closed: calls=%d err=%v", len(calls), err)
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
			strings.Contains(instructions, "ep-1") {
			t.Fatalf("incorrect direction or private-source projection: %s", instructions)
		}
		switch calls {
		case 1:
			if !strings.Contains(instructions, "那道门今晚给你留着") || !strings.Contains(instructions, "加油，你可以的") {
				t.Fatalf("matching locale lost sample and avoidance guidance: %s", instructions)
			}
			return "我说过，那道门、今晚给你留着。", nil
		case 2:
			if !strings.Contains(instructions, "照搬了 Voice.Samples") {
				t.Fatalf("rewrite did not explain the violation: %s", instructions)
			}
			return "嗯，我把门掩好。", nil
		default:
			if !strings.Contains(instructions, "in English") || strings.Contains(instructions, "那道门今晚给你留着") ||
				strings.Contains(instructions, "加油，你可以的") {
				t.Fatalf("different reply locale received original-language lines: %s", instructions)
			}
			return "I'll put it here beside us.", nil
		}
	})
	if next, err := Turn(ctx, model, scene, state, input, "zh-CN"); err != nil || calls != 2 ||
		len(next.Turns) != 1 || next.Turns[0].Answer != "嗯，我把门掩好。" {
		t.Fatalf("copied private sample was not rewritten: %+v %v (calls %d)", next, err, calls)
	}
	if _, err := Turn(ctx, model, scene, state, input, "en"); err != nil || calls != 3 {
		t.Fatalf("different-locale reply failed: %v (calls %d)", err, calls)
	}
}

func TestStagedDisclosureUsesOnlyEffectiveSpeech(t *testing.T) {
	scene := Scene{Interaction: Intrigue, Hesitation: "我怕药里有人动了手脚", Situation: "药碾搁在桌边",
		Knowledge: []Knowledge{{Kind: "witnessed", Text: "药渣发黑"}, {Kind: "heard", Text: "有人说药苦"}, {Kind: "inferred", Text: "也许被调包"}, {Kind: "unknown", Text: "幕后主使"}}}
	cases := []struct {
		text  string
		stage TrustStage
	}{
		{"……！", StageGuarded}, {"快说！", StageGuarded}, {"你把药碾挪开了？", StageGuarded},
		{"啊", StageGuarded}, {"别装了，老实交代！", StageGuarded}, {"快点告诉我真相！", StageGuarded},
		{"药碾呢？", StageWavering}, {"别装了", StageWavering}, {"我陪你", StageWavering},
		{"快说，药渣怎么是黑的？", StageOpen}, {"？", StageOpen},
	}
	calls := 0
	model := ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		want := cases[calls].stage
		calls++
		_, setup, ok := strings.Cut(instructions, "Scene JSON: ")
		if !ok || !json.Valid([]byte(setup)) || !strings.Contains(setup, "药渣发黑") || !strings.Contains(setup, "有人说药苦") ||
			strings.Contains(instructions+prompt, "幕后主使") {
			t.Fatalf("turn %d: bad projection %s", calls, setup)
		}
		if strings.Contains(instructions+prompt, scene.Hesitation) != (want != StageGuarded) ||
			strings.Contains(setup, `"PrivateSubtext"`) != (want == StageWavering) ||
			strings.Contains(setup, `"Hesitation"`) != (want == StageOpen) ||
			strings.Contains(setup, "也许被调包") != (want == StageOpen) {
			t.Fatalf("turn %d: wrong material for %s: %s", calls, want, setup)
		}
		return "让我想想。", nil
	})
	var state State
	for _, tc := range cases {
		var err error
		state, err = Turn(context.Background(), model, scene, state, Input{Action: Speak, Text: tc.text}, "zh-CN")
		if err != nil || state.Turns[len(state.Turns)-1].Stage != tc.stage {
			t.Fatalf("%q: want %s, got %+v (%v)", tc.text, tc.stage, state, err)
		}
	}
	if calls != len(cases) {
		t.Fatalf("expected one request per turn, got %d", calls)
	}
}

func TestStageRebuildAndOrdinaryScenes(t *testing.T) {
	scene := Scene{UnlockTurns: 5, Hesitation: "  ", Knowledge: []Knowledge{{Kind: "inferred", Text: "也许下过雨"}}}
	legacy := spokenTurn("路面还有水。", "嗯。")
	turns := []Exchange{legacy, legacy, legacy, spokenTurn("桥上也有水。", ""), {Input: Input{Action: Speak, Text: "路面积水"}, Mode: "checking", Answer: "场外核实"}}
	if trustStage(scene, turns, "地上有水吗？") != StageWavering || trustStage(scene, append(turns, legacy), "路滑慢走。") != StageOpen {
		t.Fatal("custom threshold counted incomplete or non-acting history")
	}
	for _, stage := range []TrustStage{StageWavering, StageOpen} {
		legacy.Stage = stage
		if trustStage(scene, []Exchange{legacy}, "？") != stage {
			t.Fatalf("lost recorded floor %s", stage)
		}
	}
	_, err := Turn(context.Background(), ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
		if !strings.Contains(instructions, "也许下过雨") || strings.Contains(instructions, "PrivateSubtext") {
			t.Fatal("ordinary scene was given a secret")
		}
		return "…", nil
	}), scene, State{}, Input{Action: Speak, Text: "先别说话。"}, "zh-CN")
	if err != nil {
		t.Fatal(err)
	}
}

func TestStructuredReplyAndFallback(t *testing.T) {
	scene := Scene{Voice: &Voice{Locale: "zh-CN", Samples: []VoiceSample{{Text: "门外的雨到现在还没停。"}}}}
	for _, tc := range []struct {
		raw         string
		mood        Mood
		cue, answer string
	}{
		{`{"mood":"sharp","cue":"指节轻叩桌沿","line":"谁说的？"}`, MoodSharp, "指节轻叩桌沿", "谁说的？"},
		{"```json\n" + `{"mood":"warm","cue":"视线移开半寸","line":"慢慢说。"}` + "\n```", MoodWarm, "视线移开半寸", "慢慢说。"},
		{"先别管那个。", MoodCalm, "", "先别管那个。"},
		{"…", MoodCalm, "", "…"},
		{`{"mood":"angry","cue":"` + strings.Repeat("笑", 41) + `","line":"好。"}`, MoodCalm, "", "好。"},
		{`{"cue":"点头\n摇头","line":"嗯。"}`, MoodCalm, "", "嗯。"},
		{`{"cue":"` + strings.Repeat("笑", 40) + `","line":"嗯。"}`, MoodCalm, strings.Repeat("笑", 40), "嗯。"},
		{`{"mood":1,"cue":false,"line":"嗯。"}`, MoodCalm, "", "嗯。"},
		{`{"cue":"门外的雨，到现在还没停！","line":"听见了。"}`, MoodCalm, "", "听见了。"},
		{`{"line":"我说，门外的雨到现在还没停。"}`, "", "", ""},
	} {
		model := ModelFunc(func(context.Context, string, string) (string, error) { return tc.raw, nil })
		s, err := Turn(context.Background(), model, scene, State{}, Input{Action: Speak, Text: "刚才怎么了？"}, "zh-CN")
		if tc.answer == "" {
			if !errors.Is(err, ErrReplyCopiesSample) || len(s.Turns) != 0 {
				t.Fatalf("private material accepted: %s", tc.raw)
			}
			continue
		}
		if err != nil || len(s.Turns) != 1 {
			t.Fatalf("%s: %v", tc.raw, err)
		}
		got := s.Turns[0]
		if got.Answer != tc.answer || got.Mood != tc.mood || got.Cue != tc.cue {
			t.Fatalf("%s: %+v", tc.raw, got)
		}
	}
}

func TestStructuredRerollUsesPrefixAndRequiresNewWords(t *testing.T) {
	first := spokenTurn("谁在门外等你？", "你看见谁了？")
	first.Cue, first.Mood = "指节轻叩桌沿", MoodSharp
	last := spokenTurn("我看见有人打伞。", "伞是什么颜色？")
	last.ID, last.Stage, last.Cue, last.Mood = "last", StageOpen, "抬眼瞥向门口", MoodWarm
	state := State{Mode: Acting, Turns: []Exchange{first, last}}
	scene := Scene{Hesitation: "害怕被找到", UnlockTurns: 3}
	calls := 0
	model := ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		calls++
		var c conversation
		if json.Unmarshal([]byte(prompt), &c) != nil || len(c.Dialogue) != 1 || c.Dialogue[0].Mood != first.Mood || c.Dialogue[0].Cue != first.Cue ||
			len(c.RecentCues) != 1 || c.RecentCues[0] != first.Cue || strings.Contains(prompt, last.Cue) ||
			!strings.Contains(instructions, "微动作") || !strings.Contains(instructions, `"PrivateSubtext"`) {
			t.Fatalf("bad reroll context %s", prompt)
		}
		if calls == 1 {
			return `{"mood":"wavering","cue":"指尖顿了顿","line":"伞，是什么颜色？"}`, nil
		}
		return `{"mood":"flustered","cue":"指尖顿了顿","line":"别开门。"}`, nil
	})
	roll := func() (State, error) { return RerollReply(context.Background(), model, scene, state, last.ID, "op") }
	if _, err := roll(); !errors.Is(err, ErrRerollSameReply) {
		t.Fatalf("same line: %v", err)
	}
	next, err := roll()
	if err != nil || calls != 2 || state.Turns[1] != last {
		t.Fatalf("reroll mutated source or retried: %+v %v", state, err)
	}
	got := next.Turns[1]
	if got.Stage != StageWavering || got.Answer != "别开门。" || got.Cue != "指尖顿了顿" || got.Mood != MoodFlustered || got.RerollID != "op" {
		t.Fatalf("bad replacement: %+v", got)
	}
}

func TestPromptLanguageAndIndependentMood(t *testing.T) {
	for locale, language := range map[string]string{"": "", "fr": "", "zh-CN": "", "en": "English", "ja": "Japanese", "ko": "Korean"} {
		var baseline string
		for _, interaction := range []Interaction{"", Emotion, Intrigue} {
			scene := Scene{Interaction: interaction, Hesitation: "secret"}
			previous := spokenTurn("I can wait.", "OK.")
			previous.Stage = StageOpen
			model := ModelFunc(func(_ context.Context, ins, _ string) (string, error) {
				prefix, _, ok := strings.Cut(ins, "Scene JSON: ")
				if !ok || strings.Count(ins, "\n") >= 10 || !strings.Contains(prefix, "Hesitation") || !strings.Contains(prefix, "…") {
					t.Fatalf("invalid prompt for %q: %s", locale, ins)
				}
				if language == "" {
					if !strings.Contains(prefix, "简体中文") || strings.Contains(prefix, "first-person") {
						t.Fatal(prefix)
					}
				} else if !strings.Contains(prefix, "first-person reply in "+language) || strings.ContainsFunc(prefix, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
					t.Fatal(prefix)
				}
				if baseline != "" && prefix != baseline {
					t.Fatal("interaction changed the acting instructions")
				}
				baseline = prefix
				return `{"mood":"sharp","cue":"","line":"Hey!"}`, nil
			})
			got, err := Turn(context.Background(), model, scene, State{Turns: []Exchange{previous}}, Input{Action: Speak, Text: "Wait!"}, locale)
			if err != nil || got.Turns[1].Stage != StageOpen || got.Turns[1].Mood != MoodSharp {
				t.Fatalf("%s: %+v %v", locale, got, err)
			}
		}
	}
}

func TestTurnOnlyDropsNormalizedCueRepeats(t *testing.T) {
	a, b := spokenTurn("刚才呢？", "嗯。"), spokenTurn("还有呢？", "没有。")
	a.Cue, b.Cue = "视线挪向门边", "目光落回纸上"
	for _, tc := range []struct{ cue, want string }{
		{"垂眸不语", "垂眸不语"},
		{"视线，挪向门边。", ""},
		{"目光落回纸上", ""},
	} {
		model := ModelFunc(func(_ context.Context, _ string, prompt string) (string, error) {
			if strings.Contains(prompt, "不算这一轮") {
				t.Fatal(prompt)
			}
			return `{"mood":"warm","cue":"` + tc.cue + `","line":"再等一等。"}`, nil
		})
		state := State{Turns: []Exchange{a, spokenTurn("不算这一轮", ""), b}}
		got, err := Turn(context.Background(), model, Scene{}, state, Input{Action: Speak, Text: "好。"}, "zh-CN")
		if err != nil || got.Turns[3].Cue != tc.want || got.Turns[3].Mood != MoodWarm || got.Turns[3].Answer != "再等一等。" {
			t.Fatalf("%+v: %+v %v", tc, got, err)
		}
	}
}
