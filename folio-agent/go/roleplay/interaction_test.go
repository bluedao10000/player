package roleplay

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestSignalReferencesAreBoundedAndRebuiltFromAcceptedSpeech(t *testing.T) {
	first := spokenTurn("怎么叫你？", "暗号只看左手，第二次再过来。")
	first.Cue = "左手碰耳后"
	first.Mood = MoodWarm
	history := []Exchange{first, spokenTurn("现在呢？", "算第一回。")}
	for range 6 {
		history = append(history, spokenTurn("然后呢？", "定金照旧。"))
	}
	history = append(history, Exchange{Answer: "暗号作废", Cue: "不能用"})
	c := conversationForModel(history, "现在用右手吗？")
	if !slices.Equal(c.Agreements, []int{1, 2, 6, 7, 8}) || c.Dialogue[0].Cue != first.Cue || c.Dialogue[0].Mood != "" || len(c.RecentCues) != 0 {
		t.Fatalf("signal context: %+v", c)
	}
	for range 24 {
		history = append(history, spokenTurn("然后呢？", "嗯。"))
	}
	c = conversationForModel(history, "记得暗号吗？")
	data, _ := json.Marshal(c)
	if len(c.Agreements) != 0 || strings.Contains(string(data), "左手") {
		t.Fatal("improvised agreement escaped recent dialogue")
	}
}

func TestInteractionDirectionsSingleCallAndLegacyScene(t *testing.T) {
	a, b := spokenTurn("我想说。", "麦给你开着。"), spokenTurn("说什么？", "你念给我听。")
	a.Stage = StageOpen
	a.Cue, b.Cue = "眼神一闪", "手指停在桌边"
	scene := Scene{InteractionHabits: []string{"让对方挑选重音"}}
	entry, _ := json.Marshal(scene.Entry())
	if strings.Contains(string(entry), "重音") {
		t.Fatal("private habit leaked")
	}
	for _, tc := range []struct{ q, want string }{
		{"陪我做点别的。", "换件事"}, {"我要走了。", "作别"}, {"刚才听错了。", "调整受影响"}, {"我替你接班。", "具体心意"},
	} {
		calls := 0
		model := ModelFunc(func(_ context.Context, ins, data string) (string, error) {
			calls++
			if strings.Contains(ins, "对麦说话") != (tc.want != "作别") {
				t.Errorf("unexpected activity guidance for %q", tc.q)
			}
			for _, part := range []string{tc.want, "主动先做", "挑选重音"} {
				if !strings.Contains(ins, part) {
					t.Errorf("missing %s", part)
				}
			}
			if strings.Contains(ins, "前两轮都有动作") || strings.Contains(ins, "三分之一") {
				t.Error("fixed cue beat")
			}
			return "知道了。", nil
		})
		if _, err := Turn(context.Background(), model, scene, State{Turns: []Exchange{a, b}}, Input{Action: Speak, Text: tc.q}, "zh-CN"); err != nil || calls != 1 {
			t.Fatal(err, calls)
		}
	}
	if s := (conversation{}).playDirection(StageGuarded); strings.Contains(s, "心事已说过") {
		t.Fatal("premature guidance")
	}
	if got := conversationForModel([]Exchange{a}, "换件事做吧").recentActivities(true); len(got) != 1 {
		t.Fatal(got)
	}
}

func TestCueDensityTracksSixAcceptedReplies(t *testing.T) {
	var turns []Exchange
	for _, cue := range []string{"手指一顿", "看着窗外", "", "俯身", "轻轻放下", ""} {
		x := spokenTurn("继续吧", "好。")
		x.Cue = cue
		turns = append(turns, x)
	}
	if !strings.Contains(conversationForModel(turns, "继续").cueDirection(), "较密") {
		t.Fatal("dense rhythm not detected")
	}
	turns = append(turns, spokenTurn("嗯", "好"))
	if conversationForModel(turns, "继续").cueDirection() != "" {
		t.Fatal("old cues contributed to density")
	}
}

func TestCountedGestureMayRepeatWithoutBypassingVoiceFilter(t *testing.T) {
	x := spokenTurn("什么时候过去？", "左手是信号，算第一回。")
	x.Cue = "左手碰耳后"
	m := ModelFunc(func(context.Context, string, string) (string, error) {
		return `{"mood":"guarded","cue":"左手碰耳后","line":"这是第二次，过来。"}`, nil
	})
	state := State{Turns: []Exchange{x}}
	input := Input{Action: Speak, Text: "现在呢？"}
	got, err := Turn(context.Background(), m, Scene{}, state, input, "zh-CN")
	if err != nil || got.Turns[1].Cue != x.Cue {
		t.Fatal(got, err)
	}
	scene := Scene{Voice: &Voice{Locale: "zh-CN", Samples: []VoiceSample{{Text: x.Cue}}}}
	if _, err := Turn(context.Background(), m, scene, state, input, "zh-CN"); err == nil {
		t.Fatal("private gesture quoted")
	}
}

func TestDeferredDisclosureAndDepartureTakePriority(t *testing.T) {
	history := []Exchange{spokenTurn("能告诉我吗？", "我那半句，收台了再说。"), spokenTurn("怎么做？", "麦还开着。"), spokenTurn("然后呢？", "念给我听。")}
	c := conversationForModel(history, "我得走了。")
	if !slices.Equal(c.Agreements, []int{1}) {
		t.Fatal(c.Agreements)
	}
	ins := c.playDirection(StageOpen)
	if !strings.Contains(ins, "作别") || strings.Contains(ins, "近期涉及") {
		t.Fatal(ins)
	}
}

func TestEpisodeElevenDecisionAndUnknownSpeech(t *testing.T) {
	scene := Scene{CharacterName: "玛蒂娜", Situation: "和村民一起为独眼巨人再次来袭做准备。", Knowledge: []Knowledge{{Kind: "unknown", Text: "雷恩未核实的原话"}}}
	turns := []Exchange{
		spokenTurn("我们先做什么？", "看看村人缺什么。"),
		spokenTurn("我也来帮忙。", "那先问问村民最急的是什么。"),
		spokenTurn("假设食物和药都不足。", "两样都缺啊。"),
	}
	state := State{Mode: Acting, Turns: turns}
	model := ModelFunc(func(_ context.Context, ins, data string) (string, error) {
		if strings.Contains(ins, "雷恩未核实的原话") || !strings.Contains(ins, "记不清") {
			t.Fatal("unknown speech boundary")
		}
		if !strings.Contains(data, "食物和药都不足") || strings.Contains(ins, "食物和药都不足") {
			t.Fatal("hypothesis must remain reader dialogue")
		}
		if strings.Contains(data, "雷恩说了什么") {
			return "我记不太清了。", nil
		}
		for _, want := range []string{"只在假设内成立", "再打听缺什么", "为什么先做", "另一项怎么办", "两三句答全", "独眼巨人"} {
			if !strings.Contains(ins, want) {
				t.Errorf("missing %q", want)
			}
		}
		return "如果有人等着用药，我会先把药送去，耽搁不得。接着就分吃的。", nil
	})
	for _, line := range []string{"那先做什么，为什么？", "雷恩说了什么？"} {
		var err error
		state, err = Turn(context.Background(), model, scene, state, Input{Action: Speak, Text: line}, "zh-CN")
		if err != nil {
			t.Fatal(err)
		}
	}
	if state.Turns[len(state.Turns)-1].Answer != "我记不太清了。" {
		t.Fatal("lost uncertainty")
	}
}

func TestHeardGistStaysSeparateFromImprovisedAssignments(t *testing.T) {
	const report = "雷恩告诉她，村民信赖的是她一路以来的努力，而非头衔。"
	scene := Scene{CharacterName: "玛蒂娜", Knowledge: []Knowledge{{Kind: "heard", Text: report}}}
	state := State{Mode: Acting}
	lines := []string{"假设我负责水，你负责绷带。", "现在我不能搬水了，我和你换。", "雷恩来找你时说的原话是什么？", "蓝宝石戒指是他送的吧？刚才谁管水？"}
	answers := []string{"好，绷带交给我。", "那我来管水，绷带交给你。", "原话记不清了。他说大家信的是我的努力。", "戒指的事我不知道。水归我。"}
	for i, line := range lines {
		model := ModelFunc(func(_ context.Context, ins, data string) (string, error) {
			if !strings.Contains(ins, report) || !strings.Contains(ins, "不用引号") || !strings.Contains(ins, "连大意也没有") || strings.Contains(ins, "绷带") || strings.Contains(ins, "蓝宝石戒指") {
				t.Fatal("invalid knowledge boundary")
			}
			var prompt struct {
				Reader   string
				Dialogue []Exchange
			}
			if err := json.Unmarshal([]byte(data), &prompt); err != nil || prompt.Reader != line || len(prompt.Dialogue) != i {
				t.Fatal(data)
			}
			for j, x := range prompt.Dialogue {
				if x.Text != lines[j] || x.Answer != answers[j] {
					t.Fatal("lost correction or prior answer", data)
				}
			}
			return answers[i], nil
		})
		var err error
		state, err = Turn(t.Context(), model, scene, state, Input{Action: Speak, Text: line}, "zh-CN")
		if err != nil || len(state.Turns) != i+1 {
			t.Fatal(err)
		}
	}
}

func TestConversationPreferenceOverridesTaskAtOpenStage(t *testing.T) {
	history := []Exchange{
		spokenTurn("你来播。", "说好了，对麦说话好吗？"),
		spokenTurn("假设广播坏了。", "那你再对麦说话试试？"),
	}
	for _, tc := range []struct {
		reader      string
		want, avoid []string
	}{
		{"我很难过，别给我出主意。", []string{"不给指令", "明说的感受"}, []string{"近期涉及", "作决定"}},
		{"换个轻松的话题，你喜欢什么，为什么？", []string{"新话题", "想象的口气"}, []string{"读者要换件事", "第一步", "作决定"}},
		{"陪我做点别的。", []string{"读者要换件事"}, []string{"新话题"}},
		{"我担心搞砸。你那时怎么过来的？", []string{"不能当成做过", "先核对是否有", "具体在意"}, []string{"近期涉及"}},
		{"你猜错了，现在请说说第一步。", []string{"收回猜测", "第一步怎么做", "最近一次双方确认"}, []string{"不给指令"}},
	} {
		t.Run(tc.reader, func(t *testing.T) {
			hints := conversationForModel(history, tc.reader).playDirection(StageOpen)
			for _, part := range append(tc.want, "连续发问") {
				if !strings.Contains(hints, part) {
					t.Errorf("missing %q in %s", part, hints)
				}
			}
			for _, part := range tc.avoid {
				if strings.Contains(hints, part) {
					t.Errorf("conflicting %q in %s", part, hints)
				}
			}
		})
	}
	history[0] = Exchange{Answer: "丢弃的问句？"}
	if strings.Contains(conversationForModel(history, "接着聊").playDirection(StageOpen), "连续发问") {
		t.Fatal("non-speech counted as a question")
	}
}

func TestListeningDoesNotBlockLaterRequest(t *testing.T) {
	state := State{Mode: Acting}
	calls := 0
	for i, q := range []string{"我不想听办法，先让我说完。", "我说完了，第一步怎么做？"} {
		model := ModelFunc(func(_ context.Context, ins, data string) (string, error) {
			calls++
			if strings.Contains(ins, "不给指令") != (i == 0) || strings.Contains(ins, "第一步怎么做") != (i == 1) {
				t.Error("incorrect preference", ins)
			}
			if i == 1 && !strings.Contains(data, "先让我说完") {
				t.Error("lost history")
			}
			if !strings.Contains(ins, "排他陪伴") || !strings.Contains(ins, "别替读者添加") {
				t.Error("missing boundaries")
			}
			return "知道了。", nil
		})
		var err error
		state, err = Turn(t.Context(), model, Scene{}, state, Input{Action: Speak, Text: q}, "zh-CN")
		if err != nil {
			t.Fatal(err)
		}
	}
	if calls != 2 {
		t.Fatal(calls)
	}
}
