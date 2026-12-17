package dialogueeval

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/companion"
	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
)

func engineTestRequest(mode string) request {
	const source = "/work/fixture/chapter/episode#isolated-scene"
	return request{
		Mode: mode, Anchor: "isolated", Variant: "A", Question: "你看见桌旁有什么？",
		Cut: cut{
			Scene: roleplay.Scene{
				ID: "isolated-scene", CharacterName: "阿简", Label: "桌旁", Situation: "桌上有一只杯子。",
				Hesitation: "PRIVATE_HESITATION", Knowledge: []roleplay.Knowledge{
					{Kind: "witnessed", Text: "桌上有一只杯子。"},
					{Kind: "inferred", Text: "CHARACTER_INFERENCE"},
					{Kind: "unknown", Text: "FUTURE_KNOWLEDGE"},
				},
				Evidence: []roleplay.Evidence{{Chapter: "episode", Scene: "isolated-scene", URL: source}},
				Voice:    &roleplay.Voice{Locale: "zh-CN", Samples: []roleplay.VoiceSample{{Text: "PRIVATE_STYLE_SAMPLE"}}},
			},
			Facts: []string{"桌上有一只杯子。"}, Source: source,
		},
	}
}

func TestDialogueEngineAUsesUnwrappedRequests(t *testing.T) {
	for _, mode := range []string{"roleplay", "companion"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			r := engineTestRequest(mode)
			const answer = `{"mood":"calm","cue":"","line":"我只看见一只杯子。"}`
			var gotSystem, gotInput string
			calls := 0
			model := func(_ context.Context, system, input string) (string, error) {
				calls++
				gotSystem, gotInput = system, input
				return answer, nil
			}
			if _, details, err := play(ctx, r, model); err != nil || !reflect.DeepEqual(details, trace{}) {
				t.Fatalf("variant A returned trace %+v, error %v", details, err)
			}
			if calls != 1 {
				t.Fatalf("variant A made %d calls", calls)
			}
			compare := func(_ context.Context, system, input string) (string, error) {
				if system != gotSystem || input != gotInput {
					t.Fatal("variant A changed the actual Go model request")
				}
				return answer, nil
			}
			var err error
			switch mode {
			case "roleplay":
				_, err = roleplay.Turn(ctx, roleplay.ModelFunc(compare), r.Cut.Scene, r.Prior.Role,
					roleplay.Input{ID: "turn-1", Action: roleplay.Speak, Text: r.Question}, engineLocale)
				for _, marker := range []string{"PRIVATE_HESITATION", "CHARACTER_INFERENCE", "FUTURE_KNOWLEDGE"} {
					if strings.Contains(gotSystem+gotInput, marker) {
						t.Fatalf("guarded role request included %s", marker)
					}
				}
			case "companion":
				material, cutErr := engineCutContext(r)
				if cutErr != nil {
					t.Fatal(cutErr)
				}
				baseline := exploration.Orchestrator{Locale: engineLocale, Model: engineStreamFunc(func(ctx context.Context, system, input string, emit func(string) error) error {
					output, err := compare(ctx, system, input)
					if err != nil {
						return err
					}
					return emit(output)
				})}
				_, err = baseline.Execute(ctx, r.Question, false, material, &engineTools{ctx: ctx})
			}
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestDialogueEngineCompanionUsesVisibleContext(t *testing.T) {
	const hidden = "章末才揭晓的口供"
	r := engineTestRequest("companion")
	r.Prior.History = []exploration.HistoryEntry{
		{Question: "桌面是什么样？", Answer: "杯子放在桌边。"},
		{Question: "可以剧透吗？", Answer: "EXPLICIT_REVEAL_HISTORY"},
		{Question: "证人说什么了？", Answer: hidden},
		{Question: "PENDING_HISTORY_QUESTION"},
	}
	base, err := engineCutContext(r)
	if err != nil {
		t.Fatal(err)
	}
	member := companion.Member{Chapter: base.Position.Chapter}
	guard := companion.EpisodePack{Member: member, EpisodeData: companion.Episode{
		Body: companion.EpisodeBody{Clues: []companion.Clue{{Detail: "口供", CoreMysteryNote: hidden}}},
	}}
	base.Visibility = exploration.NewVisibility([]companion.Member{member}, []companion.EpisodePack{guard}, nil, base.Position, r.Question, nil, false)
	for _, variant := range []string{"A", "B", "C", "D", "E"} {
		t.Run(variant, func(t *testing.T) {
			r.Variant = variant
			visibleFollowUp := "杯子放的位置有变化吗？"
			tools := engineTools{ctx: t.Context(), onPublish: func(_ string, cards []exploration.Card, update exploration.CompanionUpdate) error {
				if update.Final {
					if len(cards) != 1 || cards[0].Href != r.Cut.Source || len(update.Bindings) != 1 ||
						!slices.Equal(update.Bindings[0].CardIDs, []string{cards[0].ID}) {
						t.Fatalf("unexpected final citations: cards=%+v bindings=%+v", cards, update.Bindings)
					}
					if !slices.Equal(update.FollowUps, []string{visibleFollowUp}) {
						t.Fatalf("unexpected follow-ups: %v", update.FollowUps)
					}
				}
				return nil
			}}
			model := func(_ context.Context, system, input string) (string, error) {
				for _, marker := range []string{hidden, "证人说什么了？", "EXPLICIT_REVEAL_HISTORY", "PENDING_HISTORY_QUESTION",
					"PRIVATE_HESITATION", "PRIVATE_STYLE_SAMPLE", "CHARACTER_INFERENCE", "FUTURE_KNOWLEDGE"} {
					if strings.Contains(system+input, marker) {
						t.Fatalf("companion request included %s", marker)
					}
				}
				for _, visible := range []string{r.Cut.Facts[0], r.Prior.History[0].Answer, `"citation":"c1"`} {
					if !strings.Contains(strings.ReplaceAll(input, " ", ""), visible) {
						t.Fatalf("companion request lacked %s", visible)
					}
				}
				return "我瞧见桌上那只杯子。〔c1,c999〕\n[[FOLLOWUPS]]\n" + hidden + "是什么？\n" + visibleFollowUp, nil
			}
			next, _, err := engineExecuteCompanion(t.Context(), r, base, model, &tools)
			if err != nil {
				t.Fatal(err)
			}
			if !tools.published || len(next.History) != len(r.Prior.History)+1 ||
				strings.TrimSpace(next.History[len(next.History)-1].Answer) != "我瞧见桌上那只杯子。" {
				t.Fatalf("unexpected accepted companion history: %+v", next.History)
			}
		})
	}
}

func TestDialogueEngineCompanionRejectsPartialOrFailedTurns(t *testing.T) {
	const partial = "这段只在预览出现。〔c1〕"
	failure := errors.New("simulated abort")
	for _, tt := range []struct {
		name        string
		output      string
		modelErr    error
		cancel      bool
		publishErr  error
		wantPreview bool
		wantFinal   bool
		wantError   error
	}{
		{name: "partial stream then failure", output: partial, modelErr: failure, wantPreview: true, wantError: failure},
		{name: "final publication rejected", output: partial, publishErr: failure, wantPreview: true, wantFinal: true, wantError: failure},
		{name: "no visible answer", output: "〔c1〕"},
		{name: "canceled", output: partial, cancel: true, wantError: context.Canceled},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			r := engineTestRequest("companion")
			r.Prior.History = []exploration.HistoryEntry{{Question: "原来的问题？", Answer: "原来的回答。"}}
			material, err := engineCutContext(r)
			if err != nil {
				t.Fatal(err)
			}
			previews, interim, finals := 0, 0, 0
			tools := engineTools{ctx: ctx, preview: func(string, int) { previews++ }, onPublish: func(_ string, _ []exploration.Card, update exploration.CompanionUpdate) error {
				if update.Final {
					finals++
					return tt.publishErr
				}
				interim++
				return nil
			}}
			model := func(context.Context, string, string) (string, error) {
				if tt.cancel {
					cancel()
				}
				return tt.output, tt.modelErr
			}
			next, _, err := engineExecuteCompanion(ctx, r, material, model, &tools)
			if err == nil || tt.wantError != nil && !errors.Is(err, tt.wantError) || !reflect.DeepEqual(next, r.Prior) || tools.published {
				t.Fatalf("partial/failed turn was accepted: next=%+v err=%v", next, err)
			}
			if (previews > 0) != tt.wantPreview || (interim > 0) != tt.wantPreview || (finals > 0) != tt.wantFinal {
				t.Fatalf("unexpected delivery: %d previews, %d interim saves and %d final attempts", previews, interim, finals)
			}
		})
	}
}

func TestDialogueEnginePlayerContextUsesOnlyBoundMaterials(t *testing.T) {
	r := engineTestRequest("companion")
	material, err := engineCutContext(r)
	if err != nil {
		t.Fatal(err)
	}
	r.Cut.Cards = []hint{{ID: "unbound", Kind: "fact", Text: "UNBOUND_FIXTURE_CARD", Keywords: []string{"桌旁"}, Source: r.Cut.Source}}
	for _, variant := range []string{"C", "D", "E"} {
		t.Run(variant, func(t *testing.T) {
			r.Variant = variant
			model := func(_ context.Context, system, input string) (string, error) {
				if strings.Contains(system+input, "UNBOUND_FIXTURE_CARD") || !strings.Contains(input, r.Cut.Facts[0]) {
					t.Fatal("Player context did not preserve its publication boundary")
				}
				return "杯子在桌上。", nil
			}
			if _, result, err := playCompanion(t.Context(), r, material, model); err != nil || len(result.Selected) != 0 {
				t.Fatalf("Player context returned trace %+v, error %v", result, err)
			}
		})
	}
}

func TestDialogueEngineForksKeepSeparateHistory(t *testing.T) {
	for _, mode := range []string{"roleplay", "companion"} {
		t.Run(mode, func(t *testing.T) {
			r := engineTestRequest(mode)
			var err error
			r.Prior, _, err = play(t.Context(), r, engineTestReply("共同前缀在桌上。"))
			if err != nil {
				t.Fatal(err)
			}
			r.Prior.Role.Turns = slices.Grow(r.Prior.Role.Turns, 3)
			r.Prior.History = slices.Grow(r.Prior.History, 3)
			r.Question = "换到左边看看。"
			left, _, err := play(t.Context(), r, engineTestReply("左边的说法。"))
			if err != nil {
				t.Fatal(err)
			}
			r.Question = "换到右边看看。"
			checked := false
			right, _, err := play(t.Context(), r, func(ctx context.Context, system, input string) (string, error) {
				if strings.Contains(input, "左边") || !strings.Contains(input, "共同前缀") {
					t.Fatalf("wrong branch reached the model: %s", input)
				}
				checked = true
				return engineTestReply("右边的说法。")(ctx, system, input)
			})
			if err != nil || !checked {
				t.Fatalf("right branch error: %v", err)
			}
			if mode == "roleplay" {
				if len(r.Prior.Role.Turns) != 1 || left.Role.Turns[1].Answer != "左边的说法。" || right.Role.Turns[1].Answer != "右边的说法。" {
					t.Fatal("roleplaying fork changed an accepted branch")
				}
			} else if len(r.Prior.History) != 1 || left.History[1].Answer != "左边的说法。" || right.History[1].Answer != "右边的说法。" {
				t.Fatal("companion fork changed an accepted branch")
			}
		})
	}
}

func TestDialogueEngineRoleRerollUsesOriginalQuestionAndPrefix(t *testing.T) {
	ctx := t.Context()
	r := engineTestRequest("roleplay")
	var err error
	r.Prior, _, err = play(ctx, r, engineTestReply(`{"mood":"calm","cue":"目光落在杯沿","line":"就约好，碰杯沿是暗号。"}`))
	if err != nil {
		t.Fatal(err)
	}
	const question = "我愿意守着这个暗号。"
	const original = `{"mood":"sharp","cue":"指尖顿了一下","line":"得等到第二下才算数。"}`
	r.Question = question
	r.Prior, _, err = play(ctx, r, engineTestReply(original))
	if err != nil {
		t.Fatal(err)
	}
	before := r.Prior.Role.Turns[1]
	if before.Stage != roleplay.StageWavering || before.Mood != roleplay.MoodSharp || before.Cue != "指尖顿了一下" {
		t.Fatalf("native role metadata was lost: %+v", before)
	}
	r.Question = "这不能替换原问题。"
	model := func(_ context.Context, system, input string) (string, error) {
		for _, want := range []string{question, `"Agreements":[1]`, "碰杯沿是暗号", "目光落在杯沿"} {
			if !strings.Contains(input, want) {
				t.Fatalf("reroll request missing %s: %s", want, input)
			}
		}
		for _, replaced := range []string{before.Answer, before.Cue, r.Question} {
			if strings.Contains(input, replaced) {
				t.Fatalf("reroll request included replaced material %s", replaced)
			}
		}
		if !strings.Contains(system, "Previous mood: sharp.") {
			t.Fatal("native reroll guidance was lost")
		}
		return `{"mood":"warm","cue":"指尖顿了一下","line":"等我开口，那才算数。"}`, nil
	}
	replaced, _, err := engineReroll(ctx, r, model, before.ID, "retry-1")
	if err != nil {
		t.Fatal(err)
	}
	after := replaced.Role.Turns[1]
	if len(replaced.Role.Turns) != 2 || after.ID != before.ID || after.Text != question || after.RerollID != "retry-1" ||
		after.Stage != before.Stage || after.Mood != roleplay.MoodWarm || after.Cue != "" || r.Prior.Role.Turns[1] != before {
		t.Fatalf("reroll did not replace a single reply independently: %+v", after)
	}
	unchanged, _, err := engineReroll(ctx, r, engineTestReply(original), before.ID, "retry-2")
	if !errors.Is(err, roleplay.ErrRerollSameReply) || !reflect.DeepEqual(unchanged, r.Prior) {
		t.Fatalf("same reply reroll returned state %+v, error %v", unchanged, err)
	}
	r.Prior = replaced
	unchanged, _, err = engineReroll(ctx, r, nil, before.ID, "retry-1")
	if !errors.Is(err, roleplay.ErrRerollUnavailable) || !reflect.DeepEqual(unchanged, replaced) {
		t.Fatalf("duplicate reroll returned state %+v, error %v", unchanged, err)
	}
}

func TestDialogueEngineRoleAcceptsSilenceAndExitButRejectsErrors(t *testing.T) {
	r := engineTestRequest("roleplay")
	r.Question = "先别说话，听我说完。"
	silent, _, err := play(t.Context(), r, engineTestReply(`{"mood":"calm","cue":"","line":"…"}`))
	if err != nil || len(silent.Role.Turns) != 1 || silent.Role.Turns[0].Answer != "…" || silent.Role.RerollTarget() != "" {
		t.Fatalf("unexpected native silence: %+v, %v", silent, err)
	}
	r.Prior = silent
	r.Question = "你可以开口了。"
	failure := errors.New("role model failed")
	unchanged, _, err := play(t.Context(), r, func(context.Context, string, string) (string, error) {
		return "一段未完成的回复。", failure
	})
	if !errors.Is(err, failure) || !reflect.DeepEqual(unchanged, silent) {
		t.Fatalf("failed role turn changed the session: %+v, %v", unchanged, err)
	}
	r.Question = "先到这里吧。"
	ended, _, err := play(t.Context(), r, nil)
	if err != nil || ended.Role.Mode != roleplay.Ended || len(ended.Role.Turns) != 2 || ended.Role.Turns[1].Answer != "" {
		t.Fatalf("unexpected native exit: %+v, %v", ended, err)
	}
	r.Prior = ended
	r.Question = "还听得见吗？"
	unchanged, _, err = play(t.Context(), r, nil)
	if !errors.Is(err, roleplay.ErrEnded) || !reflect.DeepEqual(unchanged, ended) {
		t.Fatalf("ended role accepted another turn: %+v, %v", unchanged, err)
	}
}

func engineTestReply(output string) invoke {
	return func(context.Context, string, string) (string, error) { return output, nil }
}
