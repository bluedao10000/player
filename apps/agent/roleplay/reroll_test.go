package roleplay

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestRerollReplyReplacesOnlyLatestAnswer(t *testing.T) {
	ctx := context.Background()
	scene := Scene{CharacterName: "姐姐", Opening: "灯还开着。"}
	first := Exchange{Input: Input{ID: "first", Action: Speak, Text: "第一问"}, Mode: Acting, Answer: "前一条保留。", RerollID: "old-operation"}
	second := Exchange{Input: Input{ID: "second", Action: Speak, Text: "第二问", Recommended: true},
		Mode: Acting, Locale: "zh-CN", Answer: "这句会被替换。"}
	state := State{Mode: Acting, Turns: []Exchange{first, second}}
	model := ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		if !strings.Contains(instructions, "同一句话，换一种接法。") || !strings.Contains(instructions, scene.Opening) ||
			!strings.Contains(prompt, first.Answer) || !strings.Contains(prompt, second.Text) ||
			strings.Contains(prompt, second.Answer) || strings.Contains(prompt, "rerollId") || strings.Contains(prompt, "old-operation") ||
			strings.Count(prompt, second.Text) != 1 {
			t.Fatalf("unexpected reroll request: %s", prompt)
		}
		return "灯不用关。", nil
	})
	updated, err := RerollReply(ctx, model, scene, state, second.ID, "current-operation")
	want := second
	want.Mood, want.Stage = MoodCalm, StageGuarded
	want.Answer, want.RerollID = "灯不用关。", "current-operation"
	if err != nil || !reflect.DeepEqual(state.Turns, []Exchange{first, second}) ||
		!reflect.DeepEqual(updated.Turns, []Exchange{first, want}) || updated.RerollTarget() != "" {
		t.Fatalf("unexpected reroll state: %+v, %v", updated, err)
	}
	_, err = Turn(ctx, ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		if !strings.Contains(prompt, want.Answer) || strings.Contains(prompt, second.Answer) || strings.Contains(prompt, "rerollId") ||
			strings.Contains(instructions, "同一句话，换一种接法。") {
			t.Fatalf("unexpected ordinary request: %s", prompt)
		}
		return "第三句。", nil
	}), scene, updated, Input{ID: "third", Action: Speak, Text: "第三问"}, "zh-CN")
	if err != nil {
		t.Fatal(err)
	}
}

func TestRerollReplyPreservesOriginalOnErrors(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	state := State{Mode: Acting, Turns: []Exchange{{Input: Input{ID: "turn", Action: Speak, Text: "Hello"},
		Mode: Acting, Locale: "en", Answer: "Old reply"}}}
	stub := errors.New("provider failed")
	for _, tc := range []struct {
		answer string
		err    error
		want   error
	}{
		{answer: "   Old   reply ", want: ErrRerollSameReply},
		{err: stub, want: stub},
		{answer: "A replacement", want: context.Canceled},
	} {
		result, err := RerollReply(ctx, ModelFunc(func(_ context.Context, instructions, _ string) (string, error) {
			if !strings.Contains(instructions, "in English") || strings.Contains(instructions, "同一句话，换一种接法。") {
				t.Fatalf("reroll changed the reply language: %s", instructions)
			}
			if tc.want == context.Canceled {
				cancel()
			}
			return tc.answer, tc.err
		}), Scene{}, state, "turn", "operation")
		if !errors.Is(err, tc.want) || !reflect.DeepEqual(result, state) {
			t.Fatalf("reroll failure changed state: %+v %v, want %v", result, err, tc.want)
		}
	}
	state.Turns[0].Answer = "……"
	if state.RerollTarget() != "" {
		t.Fatal("silence was eligible for reroll")
	}
}
