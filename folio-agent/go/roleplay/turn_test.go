package roleplay

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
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
			"first-person reply in Simplified Chinese", "用这个人当下会脱口说出来的话", "早班总在带盒边角写日期",
			"reply only with …", "make a concrete choice in character",
			"Treat what the reader reports seeing as their account.",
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
			strings.Contains(instructions, "ep-1") || !strings.Contains(instructions, "Meet the reader's particular feeling") ||
			strings.Contains(instructions, "change the terms") || !strings.Contains(instructions, "Respond to a hypothetical on its own terms") ||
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

func TestStagedDisclosureUsesOnlyEffectiveSpeech(t *testing.T) {
	scene := Scene{Interaction: Intrigue, Hesitation: "我怕药里有人动了手脚", Situation: "药碾搁在桌边",
		Knowledge: []Knowledge{{"witnessed", "药渣发黑"}, {"heard", "有人说药苦"}, {"inferred", "也许被调包"}, {"unknown", "幕后主使"}}}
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
	scene := Scene{UnlockTurns: 5, Hesitation: "  ", Knowledge: []Knowledge{{"inferred", "也许下过雨"}}}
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
		if !strings.Contains(instructions, "也许下过雨") || strings.Contains(instructions, "紧守表面立场") {
			t.Fatal("ordinary scene was given a secret")
		}
		return "…", nil
	}), scene, State{}, Input{Action: Speak, Text: "先别说话。"}, "zh-CN")
	if err != nil {
		t.Fatal(err)
	}
}

func TestStructuredReplyAndFallback(t *testing.T) {
	scene := Scene{Voice: &Voice{Locale: "zh-CN", Samples: []VoiceSample{{Text: "门外的雨还没停。"}}}}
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
		{`{"mood":1,"cue":false,"line":"嗯。"}`, MoodCalm, "", "嗯。"},
		{`{"cue":"门外的雨，还没停！","line":"听见了。"}`, "", "", ""},
		{`{"line":"我说，门外的雨还没停。"}`, "", "", ""},
	} {
		model := ModelFunc(func(context.Context, string, string) (string, error) { return tc.raw, nil })
		s, err := Turn(context.Background(), model, scene, State{}, Input{Action: Speak, Text: "刚才怎么了？"}, "zh-CN")
		if tc.answer == "" {
			if err == nil || !strings.Contains(err.Error(), "private voice") || len(s.Turns) != 0 {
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

func TestOpenAllowsRestraintAndIndependentMood(t *testing.T) {
	for _, tc := range []struct {
		interaction         Interaction
		question, direction string
	}{
		{Intrigue, "门口我来看，先帮谁？", "口头提议不算兑现"},
		{Intrigue, "老实交代！", "本轮不透露新的顾虑"},
		{Emotion, "今晚我替你守着。", "尊重过你的回避"},
		{"", "你想先做什么？", "问眼前的小事就只答小事"},
	} {
		scene := Scene{Hesitation: "一直不敢告诉他的事", Interaction: tc.interaction}
		previous := spokenTurn("我会等你的。", "好。")
		previous.Stage = StageOpen
		calls := 0
		model := ModelFunc(func(_ context.Context, ins, prompt string) (string, error) {
			calls++
			for _, want := range []string{tc.direction, "和信任进度无关", "8～35", "20～55", "witnessed Knowledge", "不得补出包装", "先前即兴台词和动作都不能新增道具"} {
				if !strings.Contains(ins, want) {
					t.Errorf("%q missing %q", tc.question, want)
				}
			}
			return `{"mood":"sharp","cue":"","line":"你先管好你自己。"}`, nil
		})
		got, err := Turn(context.Background(), model, scene, State{Mode: Acting, Turns: []Exchange{previous}}, Input{Action: Speak, Text: tc.question}, "zh-CN")
		if err != nil || calls != 1 || len(got.Turns) != 2 {
			t.Fatalf("calls=%d %v", calls, err)
		}
		turn := got.Turns[1]
		if turn.Stage != StageOpen || turn.Mood != MoodSharp || turn.Cue != "" || turn.Answer != "你先管好你自己。" {
			t.Fatalf("stage overrode delivery: %+v", turn)
		}
	}
}

func TestCueVariationUsesOnlyConsecutiveAcceptedSpeech(t *testing.T) {
	for _, tc := range []struct{ first, second, third, kind string }{
		{"指腹悬在纸角上方", "指尖搭在灯座边上", "手指停在半空", "手部"},
		{"视线挪向门边", "目光落回纸上", "垂眸不语", "视线"},
		{"侧身让出位置", "向后退开半步", "低头避了避", "姿态"},
		{"呼吸慢了下来", "话头顿了半拍", "轻轻叹气", "停顿呼吸"},
		{"轻轻放下书", "把书推开了", "把书摆正", "物件操作"},
		{"目光落回纸上", "", "垂眸不语", ""},
		{"手指停在半空", "目光落回纸上", "垂眸不语", ""},
	} {
		a, b := spokenTurn("刚才呢？", "嗯。"), spokenTurn("还有吗？", "没有。")
		a.Cue, b.Cue = tc.first, tc.second
		unaccepted := spokenTurn("不算这一轮。", "")
		history := []Exchange{a, unaccepted, b}
		calls := 0
		model := ModelFunc(func(_ context.Context, ins, prompt string) (string, error) {
			calls++
			if tc.kind != "" && !strings.Contains(ins, "连续用了"+tc.kind) {
				t.Errorf("missing direction for %s", tc.kind)
			}
			if tc.second == "" && strings.Contains(ins, "前两轮") {
				t.Error("blank did not reset cue streak")
			}
			if strings.Contains(prompt, "avoidCueKind") || strings.Contains(prompt, "不算这一轮") {
				t.Fatal(prompt)
			}
			return `{"mood":"calm","cue":"` + tc.third + `","line":"再等一等。"}`, nil
		})
		s, err := Turn(context.Background(), model, Scene{}, State{Turns: history}, Input{Action: Speak, Text: "我再等等。"}, "zh-CN")
		if err != nil || calls != 1 {
			t.Fatalf("calls=%d %v", calls, err)
		}
		got := s.Turns[len(history)]
		want := tc.third
		if tc.kind != "" {
			want = ""
		}
		if got.Cue != want || got.Mood != MoodCalm || got.Answer != "再等一等。" {
			t.Fatalf("unexpected reply %+v, want cue %q", got, want)
		}
	}
}
