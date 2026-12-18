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
	stageSceneMarker  = "\nScene JSON: "
	stageGuardedFrom  = "紧守表面立场与眼下目标。面对试探可反问、岔开细节或专心手头的事，绝不交出底牌。"
	stageGuardedTo    = "紧守表面立场与眼下目标。绝不交出底牌。"
	stageWaveringTo   = "PrivateSubtext 只影响反应，不可在 line 或 cue 中说出、改述或证实。"
	stageWaveringFrom = stageWaveringTo + "可以犹豫、改口、试探对方，或只答眼下的事。"
	stageOpenStart    = "Hesitation 仅供判断，不是本轮要说的内容。"
	stageOpenEnd      = "只有本轮确实触及顾虑时，才可按性格透露一点，最多一个新事实。已经说过的不再解释，不宣告自己终于愿意坦白。"
	stageOpenAdvice   = "信任可以只表现为一个决定、请求、条件或改口。问眼前的小事就只答小事。"
	stageOpenRefusal  = "本轮不透露新的顾虑，保持已有的信任，自然回应眼前这一句。"
	stagePlayTo       = "不可编造过去的时长、人物或结局。"
	stagePlayFrom     = "若心事已说过，让它改变眼前一个决定、分工或彼此的权限。接住对方自己的经历，不重复剖白。若几轮都在原地打转，主动先做一件可回应的小事，别等读者编新情节。" + stagePlayTo
)

func runStage(ctx context.Context, variant string, probe choiceProbe, material cut, call invoke) (roleplay.Exchange, error) {
	switch variant {
	case "A":
	case "N":
		if call != nil {
			generate := call
			call = func(ctx context.Context, system, input string) (string, error) {
				filtered, err := subtractStageDirections(system, material.Scene)
				if err != nil {
					return "", err
				}
				return generate(ctx, filtered, input)
			}
		}
	default:
		return roleplay.Exchange{}, fmt.Errorf("unknown stage variant %q", variant)
	}
	return runChoice(ctx, "A", probe, material, call)
}

func subtractStageDirections(system string, scene roleplay.Scene) (string, error) {
	if strings.TrimSpace(scene.Hesitation) == "" {
		return "", errors.New("stage prompt requires a scene with Hesitation")
	}
	instructions, setup, ok := strings.Cut(system, stageSceneMarker)
	var fields map[string]json.RawMessage
	if !ok || !strings.HasPrefix(setup, "{") || !strings.HasSuffix(setup, "}") || strings.ContainsAny(setup, "\r\n") ||
		decodeFixtureJSON([]byte(setup), &fields, false) != nil {
		return "", errors.New("stage prompt has invalid Scene JSON")
	}
	for key := range fields {
		if key != "Hesitation" && strings.EqualFold(key, "Hesitation") || key != "PrivateSubtext" && strings.EqualFold(key, "PrivateSubtext") {
			return "", errors.New("stage prompt has unexpected disclosure field spelling")
		}
	}
	secret, _ := json.Marshal(scene.Hesitation)
	hesitation, subtext := fields["Hesitation"], fields["PrivateSubtext"]
	var direction, reduced string
	open := false
	switch {
	case hesitation == nil && subtext == nil:
		direction, reduced = stageGuardedFrom, stageGuardedTo
	case hesitation == nil && string(subtext) == string(secret):
		direction, reduced = stageWaveringFrom, stageWaveringTo
	case subtext == nil && string(hesitation) == string(secret):
		open = true
		var permission string
		switch scene.Interaction {
		case roleplay.Intrigue:
			permission = "博弈中，只有对方给出可用的新事实、实际承担风险或兑现承诺，才可作相应让步。口头提议不算兑现，能谈条件就先谈条件。"
		case roleplay.Emotion:
			permission = "只有对方接住此前的情绪、尊重过你的回避或给予具体陪伴，才可分享相应心事。泛泛邀请或猜中一句不够。"
		}
		direction = stageOpenStart + stageOpenAdvice + stageOpenEnd + permission
		reduced = stageOpenStart + stageOpenEnd + permission
	default:
		return "", errors.New("stage prompt has unexpected disclosure fields")
	}

	lines := strings.Split(instructions, "\n")
	var foundDirection, foundPlay bool
	for i, line := range lines {
		candidate := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(candidate, "紧守表面立场"), strings.HasPrefix(candidate, "PrivateSubtext"),
			strings.HasPrefix(candidate, "Hesitation"), strings.HasPrefix(candidate, "本轮不透露新的顾虑"):
			if foundDirection || (line != direction && !(open && line == stageOpenRefusal)) {
				return "", errors.New("stage prompt has an unexpected disclosure instruction")
			}
			foundDirection = true
			if line == direction {
				lines[i] = reduced
			}
		case strings.HasPrefix(candidate, "若心事已说过"), candidate == stagePlayTo:
			if !open || !foundDirection || foundPlay || line != stagePlayFrom {
				return "", errors.New("stage prompt has an unexpected open-stage play instruction")
			}
			foundPlay = true
			lines[i] = stagePlayTo
		}
	}
	if !foundDirection || foundPlay != open {
		return "", errors.New("stage prompt is missing an expected instruction")
	}
	return strings.Join(lines, "\n") + stageSceneMarker + setup, nil
}

func TestStageRequestsSubtractOnlyBehavior(t *testing.T) {
	_, cuts := choiceTestProbesAndCuts(t)
	material := cuts["S1-01"]
	material.Scene.UnlockTurns = 3
	material.Scene.Hesitation = "从未出口的顾虑"
	material.Scene.Opening = strings.Join([]string{stageGuardedFrom, stageWaveringFrom, stageOpenAdvice, stagePlayFrom}, stageSceneMarker)
	material.Scene.Voice = &roleplay.Voice{Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: "桌面有条裂缝。"}}}
	material.Scene.Knowledge = []roleplay.Knowledge{{Kind: "witnessed", Text: "桌上搁着药碾"}, {Kind: "inferred", Text: "药包可能掉过"}, {Kind: "unknown", Text: "不在场的缘由"}}
	history := []choiceLine{{Reader: "刚看见桌上有药碾。", Answer: stageGuardedFrom}, {Reader: "我把门虚掩上了。", Answer: "我听见了。"}, {Reader: "现在门外没有人。", Answer: "我省得。"}}
	for _, tc := range []struct {
		name, reader string
		history      int
		stage        roleplay.TrustStage
		remove       []string
		keep         string
	}{
		{"guarded", "药碾上沾了什么？", 0, roleplay.StageGuarded, []string{"面对试探可反问、岔开细节或专心手头的事，"}, "绝不交出底牌。"},
		{"wavering", "药碾上沾了什么？", 1, roleplay.StageWavering, []string{"可以犹豫、改口、试探对方，或只答眼下的事。"}, "不可在 line 或 cue 中说出、改述或证实。"},
		{"open", "药碾上沾了什么？", 2, roleplay.StageOpen, []string{stageOpenAdvice, strings.TrimSuffix(stagePlayFrom, stagePlayTo)}, "最多一个新事实。已经说过的不再解释"},
		{"open pressure", "快说！", 3, roleplay.StageOpen, []string{strings.TrimSuffix(stagePlayFrom, stagePlayTo)}, stageOpenRefusal},
		{"open ineffective", "……", 3, roleplay.StageOpen, []string{strings.TrimSuffix(stagePlayFrom, stagePlayTo)}, stageOpenRefusal},
	} {
		t.Run(tc.name, func(t *testing.T) {
			probe := choiceProbe{Anchor: "S1-01", Reader: tc.reader, History: history[:tc.history]}
			baseline, expected := choiceTestRun(t, "A", probe, material)
			head, scene, _ := strings.Cut(baseline.system, stageSceneMarker)
			for _, removed := range tc.remove {
				if strings.Count(head, removed) != 1 {
					t.Fatal("expected experiment guidance is absent or repeated")
				}
				head = strings.Replace(head, removed, "", 1)
			}
			if !strings.Contains(head, tc.keep) || (tc.stage == roleplay.StageOpen && !strings.Contains(head+"\n", "\n"+stagePlayTo+"\n")) {
				t.Fatal("expected disclosure or safety constraint missing")
			}
			for value, want := range map[string]bool{
				`"PrivateSubtext":`: tc.stage == roleplay.StageWavering, `"Hesitation":`: tc.stage == roleplay.StageOpen,
				material.Scene.Hesitation: tc.stage != roleplay.StageGuarded, "药包可能掉过": tc.stage == roleplay.StageOpen,
				"不在场的缘由": false, "桌面有条裂缝。": true, "桌上搁着药碾": true,
			} {
				if strings.Contains(scene, value) != want {
					t.Fatalf("unexpected stage visibility for %q", value)
				}
			}
			for _, variant := range []string{"A", "N"} {
				want := baseline.system
				if variant == "N" {
					want = head + stageSceneMarker + scene
				}
				calls := 0
				actual, err := runStage(t.Context(), variant, probe, material, func(_ context.Context, system, input string) (string, error) {
					calls++
					if system != want || input != baseline.input || (variant == "N" && system == baseline.system) {
						t.Fatalf("%s changed unexpected model request content", variant)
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

func TestStageRejectsPromptDriftAndRetainsReplyCheck(t *testing.T) {
	probes, cuts := choiceTestProbesAndCuts(t)
	probe := probes["quiet"]
	material := cuts[probe.Anchor]
	material.Scene.Interaction = roleplay.Intrigue
	material.Scene.Hesitation = "从未出口的顾虑"
	material.Scene.Voice = &roleplay.Voice{Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: "这句样本从未给读者看过"}}}
	probe.History = nil
	guarded, stage := choiceTestRun(t, "A", probe, material)
	if stage.Stage != roleplay.StageGuarded {
		t.Fatalf("expected a guarded-stage fixture, got %q", stage.Stage)
	}
	probe.History = []choiceLine{{Reader: "我方才已把门关了。", Answer: "我听着。"}, {Reader: "我看过门外了。", Answer: "好。"}}
	material.Scene.UnlockTurns = 3
	opened, stage := choiceTestRun(t, "A", probe, material)
	if stage.Stage != roleplay.StageOpen {
		t.Fatalf("expected an open-stage fixture, got %q", stage.Stage)
	}
	for label, system := range map[string]string{
		"missing scene":       strings.Replace(guarded.system, stageSceneMarker, "\nScene: ", 1),
		"duplicate scene":     guarded.system + stageSceneMarker + "{}",
		"missing direction":   strings.Replace(guarded.system, "\n"+stageGuardedFrom, "", 1),
		"partial direction":   strings.Replace(guarded.system, stageGuardedFrom, stageGuardedFrom+"另起一事。", 1),
		"repeated direction":  strings.Replace(guarded.system, stageGuardedFrom, stageGuardedFrom+"\n"+stageGuardedFrom, 1),
		"indented direction":  strings.Replace(guarded.system, stageGuardedFrom, stageGuardedFrom+"\n "+stageGuardedFrom, 1),
		"missing open play":   strings.Replace(opened.system, "\n"+stagePlayFrom, "", 1),
		"repeated open play":  strings.Replace(opened.system, stagePlayFrom, stagePlayFrom+"\n"+stagePlayFrom, 1),
		"disclosure mismatch": strings.Replace(opened.system, `"Hesitation":`, `"PrivateSubtext":`, 1),
	} {
		t.Run(label, func(t *testing.T) {
			if filtered, err := subtractStageDirections(system, material.Scene); err == nil || filtered != "" {
				t.Fatal("unexpected prompt structure survived the model boundary")
			}
		})
	}
	for _, variant := range []string{"A", "N"} {
		calls := 0
		exchange, err := runStage(t.Context(), variant, probe, material, func(_ context.Context, _, _ string) (string, error) {
			calls++
			return `{"mood":"calm","cue":"","line":"这句样本从未给读者看过"}`, nil
		})
		if calls != 1 || err == nil || exchange != (roleplay.Exchange{}) {
			t.Fatalf("%s accepted a private voice sample after %d calls, error %v", variant, calls, err)
		}
	}
	material.Scene.Hesitation = ""
	for _, variant := range []string{"B", "N"} {
		exchange, err := runStage(t.Context(), variant, probe, material, func(context.Context, string, string) (string, error) {
			t.Fatal("invalid stage experiment reached the model")
			return "", nil
		})
		if err == nil || exchange != (roleplay.Exchange{}) {
			t.Fatal("invalid stage experiment returned an exchange")
		}
	}
}
