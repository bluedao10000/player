package roleplay

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

type rejectVerifier struct{}

func (rejectVerifier) Verify(context.Context, VerifyInput) (Verdict, error) {
	return VerdictReject, nil
}

func TestTurnWithVerifierRejectsAtomically(t *testing.T) {
	state := State{Mode: Acting, Turns: []Exchange{{Input: Input{ID: "old", Action: Speak, Text: "之前"}, Mode: Acting, Answer: "保留"}}}
	want := state
	model := ModelFunc(func(context.Context, string, string) (string, error) { return "你会明白的。", nil })
	got, err := TurnWithVerifier(context.Background(), model, Scene{}, state, Input{ID: "new", Action: Speak, Text: "现在呢"}, "zh-CN", rejectVerifier{})
	if !errors.Is(err, ErrReplyVerificationFailed) || !reflect.DeepEqual(got, want) {
		t.Fatalf("rejected turn changed state: %+v, %v", got, err)
	}
}

func TestDeterministicVerifierAllowsOrdinaryDialogue(t *testing.T) {
	verifier := deterministicReplyVerifier{}
	verdict, err := verifier.Verify(context.Background(), VerifyInput{Reply: Exchange{Answer: "你会明白的。"}})
	if err != nil || verdict != VerdictPass {
		t.Fatalf("ordinary dialogue was rejected: %v, %v", verdict, err)
	}
}

func TestDeterministicVerifierRejectsPrivateVoiceSample(t *testing.T) {
	verifier := deterministicReplyVerifier{}
	verdict, err := verifier.Verify(context.Background(), VerifyInput{
		Scene: Scene{Voice: &Voice{Samples: []VoiceSample{{Text: "那扇门今晚给你留着。"}}}},
		Reply: Exchange{Answer: "那扇门今晚给你留着。"},
	})
	if verdict != VerdictReject || !errors.Is(err, ErrReplyVerificationFailed) {
		t.Fatalf("private sample was accepted: %v, %v", verdict, err)
	}
}

func TestDeterministicVerifierEvidenceLedger(t *testing.T) {
	tests := []struct {
		name    string
		kind    string
		text    string
		reply   string
		verdict Verdict
	}{
		{name: "heard needs source", kind: "heard", text: "城门昨夜落了雪", reply: "城门昨夜落了雪。", verdict: VerdictReject},
		{name: "heard source passes", kind: "heard", text: "城门昨夜落了雪", reply: "听说城门昨夜落了雪。", verdict: VerdictPass},
		{name: "heard remembered source passes", kind: "heard", text: "城门昨夜落了雪", reply: "听过城门昨夜落了雪。", verdict: VerdictPass},
		{name: "heard witness claim rejects", kind: "heard", text: "城门昨夜落了雪", reply: "我亲眼看见城门昨夜落了雪。", verdict: VerdictReject},
		{name: "inferred keeps uncertainty", kind: "inferred", text: "井水已经结冰", reply: "井水可能已经结冰。", verdict: VerdictPass},
		{name: "unknown certain claim rejects", kind: "unknown", text: "井水已经结冰", reply: "井水已经结冰。", verdict: VerdictReject},
		{name: "unknown question passes", kind: "unknown", text: "井水已经结冰", reply: "井水已经结冰吗？", verdict: VerdictPass},
		{name: "short overlap is ignored", kind: "unknown", text: "井水已经结冰", reply: "冰冷的风吹过。", verdict: VerdictPass},
		{name: "paraphrase is ignored", kind: "unknown", text: "井水已经结冰", reply: "水面泛着一层白霜。", verdict: VerdictPass},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			verdict, err := (deterministicReplyVerifier{}).Verify(context.Background(), VerifyInput{
				Scene: Scene{Knowledge: []Knowledge{{Kind: tt.kind, Text: tt.text}}},
				Reply: Exchange{Answer: tt.reply},
			})
			if verdict != tt.verdict {
				t.Fatalf("verdict = %v, want %v (err %v)", verdict, tt.verdict, err)
			}
		})
	}
}

func TestTurnUsesDefaultEvidenceVerifierAtomically(t *testing.T) {
	scene := Scene{Knowledge: []Knowledge{{Kind: "heard", Text: "城门昨夜落了雪"}}}
	state := State{Mode: Acting, Turns: []Exchange{{Input: Input{ID: "old", Action: Speak, Text: "之前"}, Mode: Acting, Answer: "保留"}}}
	model := ModelFunc(func(context.Context, string, string) (string, error) {
		return "{\"mood\":\"calm\",\"cue\":\"\",\"line\":\"城门昨夜落了雪。\"}", nil
	})

	got, err := Turn(context.Background(), model, scene, state, Input{ID: "new", Action: Speak, Text: "你知道昨夜下雪吗？"}, "zh-CN")
	if !errors.Is(err, ErrReplyVerificationFailed) || !reflect.DeepEqual(got, state) {
		t.Fatalf("default evidence verifier did not reject atomically: %+v, %v", got, err)
	}
}

func TestTurnCancellationSurvivesReplyVerification(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	model := ModelFunc(func(context.Context, string, string) (string, error) {
		return "{\"mood\":\"calm\",\"cue\":\"\",\"line\":\"嗯。\"}", nil
	})
	state := State{Mode: Acting, Turns: []Exchange{{Input: Input{ID: "old", Action: Speak, Text: "之前"}, Mode: Acting, Answer: "保留"}}}

	got, err := Turn(ctx, model, Scene{}, state, Input{ID: "new", Action: Speak, Text: "现在呢"}, "zh-CN")
	if !errors.Is(err, context.Canceled) || !reflect.DeepEqual(got, state) {
		t.Fatalf("cancellation changed state or was hidden: %+v, %v", got, err)
	}
}

func TestRerollWithVerifierPreservesStateOnRejection(t *testing.T) {
	state := State{Mode: Acting, Turns: []Exchange{{Input: Input{ID: "turn", Action: Speak, Text: "你好"}, Mode: Acting, Answer: "旧回复"}}}
	model := ModelFunc(func(context.Context, string, string) (string, error) { return "新回复", nil })
	got, err := RerollReplyWithVerifier(context.Background(), model, Scene{}, state, "turn", "op", rejectVerifier{})
	if !errors.Is(err, ErrReplyVerificationFailed) || !reflect.DeepEqual(got, state) {
		t.Fatalf("rejected reroll changed state: %+v, %v", got, err)
	}
}
