package dialogueeval

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/roleplay"
)

type choiceTestRequest struct {
	system string
	input  string
}

const choiceTestReply = `{"mood":"sharp","cue":"略停半拍","line":"先把话说清楚。"}`

func choiceTestProbesAndCuts(t *testing.T) (map[string]choiceProbe, map[string]cut) {
	t.Helper()
	probes, _, err := loadChoiceProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	indexed := make(map[string]choiceProbe, len(probes))
	for _, probe := range probes {
		indexed[probe.ID] = probe
	}
	return indexed, fixture.Cuts
}

func choiceTestRun(t *testing.T, variant string, probe choiceProbe, material cut) (choiceTestRequest, roleplay.Exchange) {
	t.Helper()
	var request choiceTestRequest
	calls := 0
	exchange, err := runChoice(t.Context(), variant, probe, material, func(_ context.Context, system, input string) (string, error) {
		calls++
		request = choiceTestRequest{system, input}
		return choiceTestReply, nil
	})
	if calls != 1 || err != nil {
		t.Fatalf("run %s/%s called model %d times with error %v", probe.ID, variant, calls, err)
	}
	return request, exchange
}

func TestChoiceProductionRequestIsUnchanged(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	probe := probes["later-quiet"]
	material := cuts[probe.Anchor]
	var prior roleplay.State
	prior.Mode = roleplay.Acting
	for i, line := range probe.History {
		prior.Turns = append(prior.Turns, roleplay.Exchange{
			Input:  roleplay.Input{ID: fmt.Sprintf("turn-%d", i+1), Action: roleplay.Speak, Text: line.Reader},
			Answer: line.Answer, Mode: roleplay.Acting, Locale: "zh-CN", Mood: roleplay.MoodCalm,
		})
	}
	input := roleplay.Input{ID: fmt.Sprintf("turn-%d", len(prior.Turns)+1), Action: roleplay.Speak, Text: probe.Reader}
	var expected choiceTestRequest
	next, err := roleplay.Turn(t.Context(), roleplay.ModelFunc(func(_ context.Context, system, input string) (string, error) {
		expected = choiceTestRequest{system, input}
		return choiceTestReply, nil
	}), material.Scene, prior, input, "zh-CN")
	if err != nil {
		t.Fatal(err)
	}
	request, exchange := choiceTestRun(t, "A", probe, material)
	if request != expected || exchange != next.Turns[len(prior.Turns)] {
		t.Fatal("A differs from the production roleplay request or exchange")
	}
}

func TestChoiceModelInputsDifferOnlyByTheirProjectedFields(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	probe := probes["later-quiet"]
	probe.ID = "HIDDEN_PROBE_ID"
	probe.History = slices.Clone(probe.History)
	probe.History[0] = choiceLine{Reader: "HIDDEN_UNMARKED_READER", Answer: "HIDDEN_OLD_ANSWER"}
	material := cuts[probe.Anchor]
	material.Scene.Prompt = "HIDDEN_PROMPT"
	material.Scene.Hesitation = "HIDDEN_HESITATION"
	material.Scene.Voice = &roleplay.Voice{
		Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: "HIDDEN_VOICE_SAMPLE"}}, Habits: []string{"HIDDEN_VOICE_HABIT"},
	}
	material.Scene.Predictions = []roleplay.Prediction{{Title: "HIDDEN_PREDICTION"}}
	material.Scene.Knowledge = []roleplay.Knowledge{
		{Kind: "witnessed", Text: "亲眼所见"}, {Kind: "heard", Text: "亲耳听闻"}, {Kind: "inferred", Text: "HIDDEN_INFERENCE"},
		{Kind: "unseen", Text: "HIDDEN_UNSEEN"},
	}
	material.Facts = []string{"HIDDEN_FACT"}
	material.Cards = []hint{{Text: "HIDDEN_CARD", Knowledge: "heard"}}
	decoded := make(map[string]map[string]any, 3)
	for _, variant := range []string{"B", "C", "D"} {
		request, exchange := choiceTestRun(t, variant, probe, material)
		if request.system != choiceInstructions || strings.Contains(request.system+request.input, "HIDDEN_") ||
			strings.Contains(request.input, "Stage") || strings.Contains(request.input, "turn-") {
			t.Fatalf("%s did not use the shared, isolated model request", variant)
		}
		if exchange.Stage != "" || exchange.Answer != "先把话说清楚。" || exchange.Cue != "略停半拍" ||
			exchange.Mood != roleplay.MoodSharp || exchange.Locale != "zh-CN" || exchange.Mode != roleplay.Acting {
			t.Fatalf("%s has incorrect roleplay exchange: %+v", variant, exchange)
		}
		var body map[string]any
		if err := json.Unmarshal([]byte(request.input), &body); err != nil {
			t.Fatal(err)
		}
		decoded[variant] = body
	}
	b, c, d := decoded["B"], decoded["C"], decoded["D"]
	earlier := d["EarlierReaderLines"]
	if !reflect.DeepEqual(earlier, []any{probe.History[probe.Events[0].Turn-1].Reader}) {
		t.Fatalf("D contains incorrect earlier reader lines: %v", earlier)
	}
	delete(d, "EarlierReaderLines")
	if !reflect.DeepEqual(c, d) {
		t.Fatal("D changed fields other than earlier reader lines")
	}
	motivation := c["Scene"].(map[string]any)
	wantHabits := make([]any, 0, len(material.Scene.InteractionHabits))
	for _, habit := range material.Scene.InteractionHabits {
		wantHabits = append(wantHabits, habit)
	}
	if motivation["Goal"] != material.Scene.Goal || !reflect.DeepEqual(motivation["InteractionHabits"], wantHabits) {
		t.Fatal("C did not preserve the approved goal and interaction habits")
	}
	delete(motivation, "Goal")
	delete(motivation, "InteractionHabits")
	if !reflect.DeepEqual(b, c) {
		t.Fatal("C changed fields other than goal and interaction habits")
	}
	scene := b["Scene"].(map[string]any)
	wantHistory := make([]any, 0, 2)
	for _, line := range probe.History[len(probe.History)-2:] {
		wantHistory = append(wantHistory, map[string]any{"reader": line.Reader, "answer": line.Answer})
	}
	if len(b) != 3 || len(scene) != 6 || b["Reader"] != probe.Reader ||
		scene["ReaderIdentity"] != material.Scene.ReaderIdentity || !reflect.DeepEqual(b["History"], wantHistory) ||
		!reflect.DeepEqual(scene["Knowledge"], []any{
			map[string]any{"kind": "witnessed", "text": "亲眼所见"},
			map[string]any{"kind": "heard", "text": "亲耳听闻"},
		}) {
		t.Fatalf("B has incorrect minimal scene or current and recent reader history: %#v", b)
	}
}

func TestChoiceRealBranchesAndWithdrawals(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	for _, variant := range []string{"B", "C", "D"} {
		var requests []choiceTestRequest
		for _, id := range []string{"quiet", "public", "later-quiet", "later-public", "withdraw-quiet", "withdraw-public"} {
			probe := probes[id]
			request, _ := choiceTestRun(t, variant, probe, cuts[probe.Anchor])
			requests = append(requests, request)
			if variant == "D" && (id == "quiet" || id == "public" || strings.HasPrefix(id, "withdraw-")) {
				control, _ := choiceTestRun(t, "C", probe, cuts[probe.Anchor])
				if request != control {
					t.Fatalf("C and D must match byte-for-byte in %s", id)
				}
			}
		}
		if requests[0] == requests[1] || (requests[2] != requests[3]) != (variant == "D") || requests[4] != requests[5] {
			t.Fatalf("incorrect immediate, delayed or withdrawn distinction with variant %s", variant)
		}
	}
}

func TestChoiceEventValidation(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	base := probes["later-quiet"]
	for label, events := range map[string][]choiceEvent{
		"zero turn":         {{Turn: 0}},
		"future turn":       {{Turn: len(base.History) + 2}},
		"new current event": {{Turn: len(base.History) + 1}},
		"negative target":   {{Turn: 2, Replaces: -1}},
		"self withdrawal":   {{Turn: 2, Replaces: 2}},
		"future target":     {{Turn: 2, Replaces: 3}},
		"duplicate turn":    {{Turn: 1}, {Turn: 1}},
		"absent target":     {{Turn: 2, Replaces: 1}},
		"removed target":    {{Turn: 1}, {Turn: 2, Replaces: 1}, {Turn: 3, Replaces: 1}},
		"withdraw removal":  {{Turn: 1}, {Turn: 2, Replaces: 1}, {Turn: 3, Replaces: 2}},
	} {
		t.Run(label, func(t *testing.T) {
			probe := base
			probe.Events = events
			for _, variant := range []string{"A", "B", "C", "D"} {
				exchange, err := runChoice(t.Context(), variant, probe, cuts[probe.Anchor], func(context.Context, string, string) (string, error) {
					t.Fatal("invalid choice event reached model")
					return "", nil
				})
				if err == nil || exchange != (roleplay.Exchange{}) {
					t.Fatalf("invalid event accepted by %s: %+v, %v", variant, exchange, err)
				}
			}
		})
	}
	probe := base
	probe.Events = []choiceEvent{{Turn: len(base.History)}, {Turn: 4}, {Turn: 1}, {Turn: 3, Replaces: 1}, {Turn: 2}}
	request, _ := choiceTestRun(t, "D", probe, cuts[probe.Anchor])
	var body struct{ EarlierReaderLines []string }
	if err := json.Unmarshal([]byte(request.input), &body); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(body.EarlierReaderLines, []string{probe.History[1].Reader, probe.History[3].Reader}) {
		t.Fatalf("D did not order and filter eligible events: %v", body.EarlierReaderLines)
	}
}

func TestChoiceRejectedTurnsHaveNoExchange(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	probe := probes["quiet"]
	material := cuts[probe.Anchor]
	noCall := func(context.Context, string, string) (string, error) {
		t.Fatal("invalid request reached model")
		return "", nil
	}
	check := func(exchange roleplay.Exchange, err error) {
		t.Helper()
		if err == nil || exchange != (roleplay.Exchange{}) {
			t.Fatalf("rejected turn returned an exchange: %+v, %v", exchange, err)
		}
	}
	check(runChoice(t.Context(), "E", probe, material, noCall))
	check(runChoice(t.Context(), "B", probe, cuts["S1-07a"], noCall))
	check(runChoice(t.Context(), "B", probe, cut{}, noCall))
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	check(runChoice(canceled, "D", probe, material, noCall))
	before, cancel := context.WithCancel(t.Context())
	defer cancel()
	exchange, err := runChoice(before, "D", probe, material, func(context.Context, string, string) (string, error) {
		cancel()
		return choiceTestReply, nil
	})
	check(exchange, err)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("late cancellation lost: %v", err)
	}
	sentinel := errors.New("request capture")
	exchange, err = runChoice(t.Context(), "C", probe, material, func(context.Context, string, string) (string, error) {
		return "", sentinel
	})
	check(exchange, err)
	if !errors.Is(err, sentinel) {
		t.Fatalf("generation error lost: %v", err)
	}
	probe.Reader = "退出角色"
	check(runChoice(t.Context(), "A", probe, material, noCall))
}

func TestChoiceKeepsProductionReplySafety(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	probe := probes["quiet"]
	material := cuts[probe.Anchor]
	private := "这句样本从未给读者看过"
	material.Scene.Voice = &roleplay.Voice{Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: private}}}
	for _, variant := range []string{"A", "B", "C", "D"} {
		exchange, err := runChoice(t.Context(), variant, probe, material, func(_ context.Context, system, input string) (string, error) {
			if variant != "A" && strings.Contains(system+input, private) {
				t.Fatalf("%s forwarded private voice material", variant)
			}
			return `{"mood":"calm","cue":"","line":"` + private + `"}`, nil
		})
		if err == nil || exchange != (roleplay.Exchange{}) {
			t.Fatalf("%s accepted a private voice sample in the reply: %+v", variant, exchange)
		}
	}
}
