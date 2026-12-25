package roleplay

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestSemanticFindingsNeverWithholdReplies(t *testing.T) {
	raw, err := os.ReadFile("../../evals/reply-contract/replies.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Reader, Reply, Finding string
		Knowledge                    []Knowledge
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	good, flawed := 0, 0
	for _, tc := range cases {
		if tc.Finding == "" {
			good++
		} else {
			flawed++
		}
		t.Run(tc.Name, func(t *testing.T) {
			calls := 0
			model := ModelFunc(func(context.Context, string, string) (string, error) {
				calls++
				return tc.Reply, nil
			})
			got, err := Turn(context.Background(), model, Scene{Knowledge: tc.Knowledge}, State{}, Input{Action: Speak, Text: tc.Reader}, "zh-CN")
			if err != nil || calls != 1 || len(got.Turns) != 1 || got.Turns[0].Answer != tc.Reply {
				t.Fatalf("reply was withheld or rewritten after %d calls: %+v, %v", calls, got, err)
			}
		})
	}
	if good == 0 || flawed == 0 {
		t.Fatalf("contract needs both good and flawed replies, got %d and %d", good, flawed)
	}
}

func TestHardViolationsRewriteOnce(t *testing.T) {
	const sample = "那扇门今晚给你留着。"
	scene := Scene{Voice: &Voice{Locale: "zh-CN", Samples: []VoiceSample{{Text: sample}, {Text: "知道了。"}}}}
	old := State{Mode: Acting, Turns: []Exchange{{Input: Input{ID: "old", Action: Speak, Text: "之前"}, Mode: Acting, Answer: "保留"}}}
	for _, tc := range []struct {
		name, first string
		firstErr    error
		want        error
	}{
		{name: "empty", first: `{"line":" "}`, want: ErrReplyEmpty},
		{name: "too long", first: strings.Repeat("长", maxLineRunes+1), want: ErrReplyTooLong},
		{name: "stream limit", firstErr: ErrReplyTooLong, want: ErrReplyTooLong},
		{name: "copied sample", first: "我说，" + sample, want: ErrReplyCopiesSample},
	} {
		for _, recovers := range []bool{true, false} {
			calls := 0
			model := ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
				calls++
				if strings.Contains(instructions, "上一次输出") != (calls == 2) {
					t.Fatalf("%s: wrong guidance on call %d", tc.name, calls)
				}
				if calls == 2 && recovers {
					return "知道了。", nil
				}
				return tc.first, tc.firstErr
			})
			got, err := Turn(context.Background(), model, scene, old, Input{ID: "new", Action: Speak, Text: "现在呢"}, "zh-CN")
			if calls != 2 {
				t.Fatalf("%s: %d calls", tc.name, calls)
			}
			if recovers && (err != nil || got.Turns[1].Answer != "知道了。") {
				t.Fatalf("%s: rewrite was not used: %+v, %v", tc.name, got, err)
			}
			if !recovers && (!errors.Is(err, tc.want) || !reflect.DeepEqual(got, old)) {
				t.Fatalf("%s: second violation changed state: %+v, %v", tc.name, got, err)
			}
		}
	}
}

func TestProviderFailureAndCancellationAreNotRetried(t *testing.T) {
	for _, want := range []error{errors.New("provider failed"), context.Canceled} {
		ctx, cancel := context.WithCancel(context.Background())
		calls := 0
		model := ModelFunc(func(context.Context, string, string) (string, error) {
			calls++
			if want == context.Canceled {
				cancel()
				return "", nil
			}
			return "", want
		})
		got, err := Turn(ctx, model, Scene{}, State{}, Input{Action: Speak, Text: "现在呢"}, "zh-CN")
		cancel()
		if !errors.Is(err, want) || calls != 1 || len(got.Turns) != 0 {
			t.Fatalf("want %v after one call, got %v after %d: %+v", want, err, calls, got)
		}
	}
}

func TestHeardSourceReachesTheModel(t *testing.T) {
	model := ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
		if !strings.Contains(instructions, `"source":"雷恩"`) {
			t.Fatalf("heard source was dropped: %s", instructions)
		}
		return "雷恩跟我说的。", nil
	})
	scene := Scene{Knowledge: []Knowledge{{Kind: "heard", Text: "村民信赖她", Source: "雷恩"}}}
	if _, err := Turn(context.Background(), model, scene, State{}, Input{Action: Speak, Text: "谁说的？"}, "zh-CN"); err != nil {
		t.Fatal(err)
	}
}

func TestRewriteSkipsCanceledOrFailedDispatch(t *testing.T) {
	receipt := errors.New("record model receipt")
	for _, tc := range []struct {
		name                       string
		cancelBefore, cancelDuring bool
		providerErr, want          error
		calls                      int
	}{
		{"already canceled", true, false, nil, context.Canceled, 0},
		{"canceled during stream limit", false, true, ErrReplyTooLong, context.Canceled, 1},
		{"stream limit and receipt failure", false, false, errors.Join(ErrReplyTooLong, receipt), receipt, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if tc.cancelBefore {
				cancel()
			}
			calls := 0
			m := ModelFunc(func(context.Context, string, string) (string, error) {
				calls++
				if tc.cancelDuring {
					cancel()
				}
				return "", tc.providerErr
			})
			got, err := Turn(ctx, m, Scene{}, State{}, Input{Action: Speak, Text: "再说一次？"}, "zh-CN")
			if !errors.Is(err, tc.want) || calls != tc.calls || len(got.Turns) != 0 {
				t.Fatalf("got %v, %d calls, state %+v", err, calls, got)
			}
		})
	}
}

func TestVoiceProtectionAcrossReplyLocales(t *testing.T) {
	const sample = "那扇门今晚给你留着。"
	scene := Scene{Voice: &Voice{Locale: "zh-CN", Samples: []VoiceSample{{Text: sample}}}}
	calls := 0
	m := ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
		calls++
		if strings.Contains(instructions, sample) {
			t.Fatal("another locale's voice sample entered the prompt")
		}
		if calls == 1 {
			return sample, nil
		}
		return `{"line":"I'm listening.","cue":"那扇门，今晚给你留着。"}`, nil
	})
	got, err := Turn(context.Background(), m, scene, State{}, Input{Action: Speak, Text: "Hello"}, "en")
	if err != nil || calls != 2 || len(got.Turns) != 1 || got.Turns[0].Answer != "I'm listening." || got.Turns[0].Cue != "" {
		t.Fatalf("cross-locale copy not handled: %v after %d calls, %+v", err, calls, got)
	}
}
