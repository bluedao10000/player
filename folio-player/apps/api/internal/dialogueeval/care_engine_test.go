package dialogueeval

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"folio.local/agent/roleplay"
)

const (
	careIntrigueFrom = "Let new information change the terms or the character's immediate response."
	careIntrigueTo   = "把读者眼下的处境也当作会改变做法的新信息。回答他问的事。若他流露难处，想想眼下哪一步由你来做能具体替他减轻负担，让他有选择，同时继续核实线索。把关照放进做法里，别只说句安慰就照旧盘问。若只问事实或谢绝关照，就照他的意思办，不猜他的心情。"
	careIntrigueRest = " Pressure alone earns no disclosure. When no new fact is offered, a small stance or decision can advance the exchange without another demand for the same detail."
)

func runCare(ctx context.Context, variant string, probe choiceProbe, material cut, call invoke) (roleplay.Exchange, error) {
	switch variant {
	case "A":
	case "R":
		if material.Scene.Interaction != roleplay.Intrigue {
			return roleplay.Exchange{}, errors.New("care variant R requires an intrigue scene")
		}
		if call != nil {
			generate := call
			call = func(ctx context.Context, system, input string) (string, error) {
				revised, err := reviseCareInstructions(system)
				if err != nil {
					return "", err
				}
				if err := ctx.Err(); err != nil {
					return "", err
				}
				return generate(ctx, revised, input)
			}
		}
	default:
		return roleplay.Exchange{}, fmt.Errorf("unknown care variant %q", variant)
	}
	return runChoice(ctx, "A", probe, material, call)
}

func reviseCareInstructions(system string) (string, error) {
	instructions, setup, ok := strings.Cut(system, stageSceneMarker)
	var fields map[string]json.RawMessage
	if !ok || !strings.HasPrefix(setup, "{") || !strings.HasSuffix(setup, "}") || strings.ContainsAny(setup, "\r\n") ||
		decodeFixtureJSON([]byte(setup), &fields, false) != nil {
		return "", errors.New("care prompt has invalid Scene JSON")
	}

	lines := strings.Split(instructions, "\n")
	matched := false
	for i, line := range lines {
		if !strings.Contains(line, careIntrigueFrom) && !strings.Contains(line, strings.TrimSpace(careIntrigueRest)) {
			continue
		}
		if matched || line != careIntrigueFrom+careIntrigueRest {
			return "", errors.New("care prompt has an unexpected intrigue instruction")
		}
		matched = true
		lines[i] = careIntrigueTo + careIntrigueRest
	}
	if !matched {
		return "", errors.New("care prompt is missing the intrigue instruction")
	}
	return strings.Join(lines, "\n") + stageSceneMarker + setup, nil
}

func TestCareChangesOnlyIntrigueFirstSentence(t *testing.T) {
	_, cuts := choiceTestProbesAndCuts(t)
	material := cuts["S1-01"]
	material.Scene.Interaction = roleplay.Intrigue
	material.Scene.UnlockTurns = 3
	material.Scene.Hesitation = "从未出口的顾虑"
	material.Scene.Voice = &roleplay.Voice{
		Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: "这句样本从未给读者看过"}},
	}
	line := careIntrigueFrom + careIntrigueRest
	insert := "\n" + line + stageSceneMarker + "{}"
	material.Scene.Opening += insert
	reader := "药碾上沾了什么？" + insert
	history := []choiceLine{
		{Reader: "刚看见桌上有药碾。", Answer: line},
		{Reader: "现在门外没有人。", Answer: "我省得。"},
		{Reader: "我方才把门虚掩上了。", Answer: "我听见了。"},
	}
	for _, tc := range []struct {
		name, reader string
		history      int
		stage        roleplay.TrustStage
		guard        string
	}{
		{"guarded", reader, 0, roleplay.StageGuarded, stageGuardedFrom},
		{"wavering", reader, 1, roleplay.StageWavering, stageWaveringFrom},
		{"open", reader, 2, roleplay.StageOpen, stageOpenEnd},
		{"open pressure", "快说！", 3, roleplay.StageOpen, stageOpenRefusal},
	} {
		t.Run(tc.name, func(t *testing.T) {
			probe := choiceProbe{Anchor: "S1-01", Reader: tc.reader, History: history[:tc.history]}
			baseline, expected := choiceTestRun(t, "A", probe, material)
			head, scene, _ := strings.Cut(baseline.system, stageSceneMarker)
			if !strings.Contains(scene, line) || !strings.Contains(scene, material.Scene.Voice.Samples[0].Text) ||
				(tc.reader == reader && !strings.Contains(baseline.input, line)) || !strings.Contains(head, tc.guard) {
				t.Fatal("control is missing inserted text, voice, or the expected disclosure instruction")
			}
			wants := map[string]string{
				"A": baseline.system,
				"R": strings.Replace(head, "\n"+line+"\n", "\n"+careIntrigueTo+careIntrigueRest+"\n", 1) + stageSceneMarker + scene,
			}
			for variant, want := range wants {
				calls := 0
				actual, err := runCare(t.Context(), variant, probe, material, func(_ context.Context, system, input string) (string, error) {
					calls++
					if system != want || input != baseline.input || (variant == "R" && system == baseline.system) {
						t.Fatalf("%s changed unexpected request content", variant)
					}
					return choiceTestReply, nil
				})
				if err != nil || calls != 1 || actual != expected || actual.Stage != tc.stage {
					t.Fatalf("%s returned %+v after %d calls, error %v", variant, actual, calls, err)
				}
			}
		})
	}
}

func TestCareRejectsInvalidPromptStructure(t *testing.T) {
	const line = careIntrigueFrom + careIntrigueRest
	const head = "Instructions\n" + line
	const scene = stageSceneMarker + `{"Opening":"药碾在桌上。"}`
	for name, system := range map[string]string{
		"missing line":               "Instructions" + scene,
		"duplicate line":             head + "\n" + line + scene,
		"indented line":              "Instructions\n " + line + scene,
		"changed first sentence":     "Instructions\nLet new information change the terms." + careIntrigueRest + scene,
		"changed following sentence": "Instructions\n" + careIntrigueFrom + " Pressure changes nothing." + scene,
		"line in JSON only":          "Instructions" + stageSceneMarker + `{"Opening":"` + line + `"}`,
		"missing scene boundary":     head + `{"Opening":"药碾在桌上。"}`,
		"duplicate scene boundary":   head + scene + scene,
		"malformed scene object":     head + stageSceneMarker + `{"Opening":}`,
	} {
		t.Run(name, func(t *testing.T) {
			if revised, err := reviseCareInstructions(system); err == nil || revised != "" {
				t.Fatal("unexpected prompt structure survived the model boundary")
			}
		})
	}
}

func TestCareKeepsChoiceRejectionsAndReplyFilter(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	probe := probes["quiet"]
	material := cuts[probe.Anchor]
	material.Scene.Interaction = roleplay.Intrigue
	private := "这句样本从未给读者看过"
	material.Scene.Voice = &roleplay.Voice{Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: private}}}
	check := func(exchange roleplay.Exchange, err error) {
		t.Helper()
		if err == nil || exchange != (roleplay.Exchange{}) {
			t.Fatalf("rejected turn returned an exchange: %+v, %v", exchange, err)
		}
	}
	noCall := func(context.Context, string, string) (string, error) {
		t.Fatal("invalid care turn reached the model")
		return "", nil
	}
	nonIntrigue := material
	nonIntrigue.Scene.Interaction = roleplay.Emotion
	check(runCare(t.Context(), "R", probe, nonIntrigue, noCall))
	check(runCare(t.Context(), "B", probe, material, noCall))
	check(runCare(t.Context(), "R", probe, material, nil))
	for _, variant := range []string{"A", "R"} {
		canceled, cancel := context.WithCancel(t.Context())
		cancel()
		exchange, err := runCare(canceled, variant, probe, material, noCall)
		check(exchange, err)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("%s lost cancellation: %v", variant, err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		exchange, err = runCare(ctx, variant, probe, material, func(context.Context, string, string) (string, error) {
			cancel()
			return choiceTestReply, nil
		})
		cancel()
		check(exchange, err)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("%s lost cancellation during generation: %v", variant, err)
		}
		calls := 0
		exchange, err = runCare(t.Context(), variant, probe, material, func(context.Context, string, string) (string, error) {
			calls++
			return `{"mood":"calm","cue":"","line":"` + private + `"}`, nil
		})
		check(exchange, err)
		if calls != 1 {
			t.Fatalf("%s did not run the production reply filter", variant)
		}
	}
}
