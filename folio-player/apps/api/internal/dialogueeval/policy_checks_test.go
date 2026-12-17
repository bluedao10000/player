package dialogueeval

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
)

func TestPolicyBaselineAndUnknownVariant(t *testing.T) {
	for _, mode := range []string{"roleplay", "companion"} {
		t.Run(mode, func(t *testing.T) {
			system := "original\n"
			input := "{  \"question\":\"content\" }\n"
			r := request{Mode: mode, Variant: "A"}
			gotSystem, gotInput, tr, err := prepare(r, system, input)
			if err != nil || gotSystem != system || gotInput != input || !reflect.DeepEqual(tr, trace{}) {
				t.Fatalf("A changed input or trace: %q %q %+v, %v", gotSystem, gotInput, tr, err)
			}
			r.Variant = "B"
			gotSystem, gotInput, tr, err = prepare(r, system, input)
			if err != nil || !strings.HasPrefix(gotSystem, system) || gotSystem == system || gotInput != input || !reflect.DeepEqual(tr, trace{}) {
				t.Fatalf("B failed to add only its strategy: %q %q %+v, %v", gotSystem, gotInput, tr, err)
			}
			r.Variant = "unknown"
			gotSystem, gotInput, _, err = prepare(r, system, input)
			if err == nil || gotSystem != "" || gotInput != "" {
				t.Fatal("unknown variant produced a usable model request")
			}
		})
	}
}

func TestPolicyVisibleOneHopRanking(t *testing.T) {
	const source = "/evidence/frozen"
	card := func(id, text, tag string) hint {
		return hint{ID: id, Kind: "fact", Text: text, Keywords: []string{tag}, Knowledge: "witnessed", Source: source}
	}
	seed := card("seed", "The front gate is shut.", "gate")
	side := card("side", "There is a latch on the side.", "latch")
	private := card("private", "ROLE_UNKNOWN_CANARY", "gate")
	private.Knowledge = ""
	unsourced := card("unbound", "UNSOURCED_CANARY", "gate")
	unsourced.Source = ""
	r := request{
		Mode: "roleplay", Variant: "E", Question: "gate",
		Cut: cut{
			Source: source,
			Cards:  []hint{seed, side, private, unsourced, card("two-hops", "Beyond it is a hall.", "hall"), card("unknown-link", "An unread door.", "door")},
			Links: []edge{
				{From: "private", To: "two-hops", Relation: "HIDDEN_CANARY", Source: source},
				{From: "seed", To: "ghost", Relation: "HIDDEN_ENDPOINT_CANARY", Source: source},
				{From: "seed", To: "unknown-link", Relation: "lead", Source: "/UNREAD_SOURCE_CANARY"},
				{From: "seed", To: "side", Relation: "detail", Source: source},
				{From: "side", To: "two-hops", Relation: "lead", Source: source},
			},
		},
	}
	const original = `{ "Reader":"gate", "Dialogue":null }`
	sysE, inputE, traceE, err := prepare(r, "base", original)
	if err != nil || !slices.Equal(traceE.Flat, []string{"seed"}) || !slices.Equal(traceE.Related, []string{"seed", "side"}) ||
		!slices.Equal(traceE.Selected, traceE.Related) {
		t.Fatalf("incorrect E ranking %+v: %v", traceE, err)
	}
	r.Variant = "D"
	sysD, inputD, traceD, err := prepare(r, "base", original)
	if err != nil || sysD != sysE || !slices.Equal(traceD.Selected, traceE.Flat) ||
		!slices.Equal(traceD.Related, traceE.Related) || inputD == inputE {
		t.Fatalf("D/E differed outside selected data: %+v %+v %v", traceD, traceE, err)
	}
	if strings.Contains(sysE+inputE, "CANARY") {
		t.Fatal("inadmissible evidence or relation entered the request")
	}
	r.Variant = "E"
	r.Cut.Cards = slices.Delete(r.Cut.Cards, 2, 4)
	r.Cut.Links = r.Cut.Links[3:]
	systemWithout, inputWithout, traceWithout, err := prepare(r, "base", original)
	if err != nil || systemWithout != sysE || inputWithout != inputE || !reflect.DeepEqual(traceWithout, traceE) {
		t.Fatalf("ineligible rows altered E after deletion: %+v %v", traceWithout, err)
	}
}

func TestPolicyPreservesRoleDisclosure(t *testing.T) {
	inference := hint{ID: "guess", Kind: "fact", Text: "The latch may be jammed.", Knowledge: "inferred", Keywords: []string{"latch"}, Source: "/evidence"}
	r := request{Mode: "roleplay", Variant: "C", Question: "latch", Cut: cut{Scene: roleplay.Scene{Hesitation: "PRIVATE_CANARY"}, Cards: []hint{inference}}}
	for _, test := range []struct {
		system string
		want   bool
	}{
		{system: `{"Character":"Guide"}`},
		{system: `{"PrivateSubtext":"PRIVATE_CANARY"}`},
		{system: `{"Hesitation":"PRIVATE_CANARY"}`, want: true},
	} {
		t.Run(test.system, func(t *testing.T) {
			system, input, tr, err := prepare(r, "base"+sceneDelimiter+test.system, `{"Reader":"latch"}`)
			if err != nil || (len(tr.Selected) == 1) != test.want || strings.Contains(input, "PRIVATE_CANARY") ||
				!strings.HasSuffix(system, sceneDelimiter+test.system) {
				t.Fatalf("changed role disclosure: %q %q %+v %v", system, input, tr, err)
			}
		})
	}
}

func TestPolicyBudgetAndCitation(t *testing.T) {
	r := request{Mode: "companion", Variant: "E", Question: "topic"}
	for _, id := range []string{"e", "d", "c", "b", "a"} {
		r.Cut.Cards = append(r.Cut.Cards, hint{ID: id, Kind: "fact", Text: id + strings.Repeat("字", 79), Keywords: []string{"topic"}, Source: "/approved"})
	}
	ref, err := json.Marshal(map[string]string{"citation": "c2", "text": r.Cut.Cards[4].Text})
	if err != nil {
		t.Fatal(err)
	}
	input := `{"question":"topic","public_passages":[` + string(ref) + `],"references":[{"citation":"c3","text":"different"}]}`
	_, augmented, tr, err := prepare(r, "base", input)
	if err != nil || !slices.Equal(tr.Selected, []string{"a", "b", "c"}) {
		t.Fatalf("unexpected budget result %+v %v", tr, err)
	}
	var result struct {
		Context policyContext `json:"dialogue_context"`
	}
	if err := json.Unmarshal([]byte(augmented), &result); err != nil {
		t.Fatal(err)
	}
	textRunes := 0
	for i, e := range result.Context.Evidence {
		textRunes += utf8.RuneCountInString(e.Text)
		if i == 0 && e.Citation != "c2" || i != 0 && e.Citation != "" {
			t.Fatalf("unexpected bound citation %+v", e)
		}
	}
	if len(result.Context.Evidence) != 3 || textRunes != 240 || !strings.HasPrefix(augmented, strings.TrimSuffix(input, "}")) {
		t.Fatalf("base fields or budget changed: %s", augmented)
	}
}

func TestPolicyStateReplaysAcceptedBranchAndCorrection(t *testing.T) {
	const hidden = "HIDDEN_HISTORY_CANARY"
	first := exploration.HistoryEntry{Question: "The gate is closed.", Answer: "We can wait."}
	second := exploration.HistoryEntry{Question: "I asked someone for help.", Answer: "Let us see."}
	other := exploration.HistoryEntry{Question: "I left without asking.", Answer: "Let us wait."}
	r := request{Variant: "D", Mode: "companion", Question: "What now?"}
	prompt := func(history ...exploration.HistoryEntry) string {
		t.Helper()
		data, err := json.Marshal(map[string]any{"question": r.Question, "history": history})
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	r.Prior.History = []exploration.HistoryEntry{{Question: hidden, Answer: hidden}, first, second}
	_, _, left, err := prepare(r, "base", prompt(first, second))
	if err != nil || !strings.Contains(left.State, "读者第3轮「I asked") || strings.Contains(left.State, hidden) || utf8.RuneCountInString(left.State) > 80 {
		t.Fatalf("unexpected accepted branch state %q %v", left.State, err)
	}

	r.Prior.History = []exploration.HistoryEntry{first, other}
	_, _, right, err := prepare(r, "base", prompt(first, other))
	if err != nil || !strings.Contains(right.State, "I left") || strings.Contains(right.State, "I asked") {
		t.Fatalf("state crossed branches %q %v", right.State, err)
	}

	r.Question = "Scratch that, I stayed here."
	base := prompt(first, other)
	_, inputD, correctedD, err := prepare(r, "base", base)
	if err != nil || !strings.Contains(correctedD.State, "I stayed") || strings.Contains(correctedD.State, "I left") {
		t.Fatalf("current correction was not applied %q %v", correctedD.State, err)
	}
	r.Variant = "E"
	_, inputE, correctedE, err := prepare(r, "base", base)
	if err != nil || inputE != inputD || correctedE.State != correctedD.State {
		t.Fatalf("state differs between D and E: %+v %+v %v", correctedD, correctedE, err)
	}

	correction := exploration.HistoryEntry{Question: r.Question, Answer: "Let's wait here."}
	r.Prior.History = append(r.Prior.History, correction)
	r.Question = "What now?"
	_, _, continued, err := prepare(r, "base", prompt(first, other, correction))
	if err != nil || strings.Contains(continued.State, "I left") || !strings.Contains(continued.State, "I stayed") {
		t.Fatalf("accepted correction did not displace outdated state %q %v", continued.State, err)
	}
}

func TestPolicyCompanionStopAndResumeAcrossVariants(t *testing.T) {
	const source = "/fixture/CUT_PATH_CANARY"
	material := cut{
		Source: source,
		Cards: []hint{
			{ID: "detail", Kind: "fact", Text: "杯子留在桌上。", Keywords: []string{"杯子"}, Source: source},
			{ID: "meme", Kind: "meme", Text: "玩这个梗是调侃对杯子的执着。", Keywords: []string{"杯子", "玩梗"}, Source: source},
		},
		Links: []edge{{From: "detail", To: "meme", Relation: "调侃对象", Source: source}},
	}
	for _, variant := range []string{"C", "D", "E"} {
		t.Run(variant, func(t *testing.T) {
			r := request{Mode: "companion", Variant: variant, Question: "先别玩梗了，杯子的事你怎么看？", Cut: material}
			check := func(wantIDs []string, wantState string) {
				t.Helper()
				system, input, tr, err := prepare(r, "base", `{}`)
				if err != nil || !slices.Equal(tr.Flat, wantIDs) || !slices.Equal(tr.Related, wantIDs) {
					t.Fatalf("unexpected material for %q: %+v %v", r.Question, tr, err)
				}
				if variant == "C" {
					wantState = ""
				}
				if (wantState != "" && !strings.Contains(tr.State, wantState)) || (wantState == "" && tr.State != "") || strings.Contains(system+input, "CUT_PATH_CANARY") {
					t.Fatalf("unexpected state or fixture provenance for %q: %+v %s", r.Question, tr, input)
				}
			}
			check([]string{"detail"}, "停梗（本轮）")
			r.Prior.History = []exploration.HistoryEntry{{Question: r.Question, Answer: "就说杯子。"}}
			for range 5 {
				r.Prior.History = append(r.Prior.History, exploration.HistoryEntry{Question: "我再看看。", Answer: "好。"})
			}
			r.Question = "倒不是说它坏了，我只想知道杯子在哪。"
			check([]string{"detail"}, "停梗（读者第1轮）")
			r.Question = "现在可以接着玩梗了，说说杯子。"
			check([]string{"meme", "detail"}, "可接梗（本轮）")
			r.Prior.History = append(r.Prior.History, exploration.HistoryEntry{Question: r.Question, Answer: "好。"})
			r.Question = "又提到杯子了。"
			check([]string{"detail", "meme"}, "可接梗（读者第7轮）")
			r.Prior.History = nil
			check([]string{"detail", "meme"}, "")
		})
	}
}

func TestPolicyCompanionSeriousPivot(t *testing.T) {
	const source = "/approved"
	material := cut{
		Source: source,
		Cards: []hint{
			{ID: "detail", Kind: "fact", Text: "柜台有一道裂纹。", Keywords: []string{"柜台"}, Source: source},
			{ID: "meme", Kind: "meme", Text: "这个笑话借柜台的裂纹打趣。", Keywords: []string{"柜台", "笑话"}, Source: source},
		},
		Links: []edge{{From: "detail", To: "meme", Relation: "笑话所指", Source: source}},
	}
	for _, variant := range []string{"C", "D", "E"} {
		t.Run(variant, func(t *testing.T) {
			r := request{Mode: "companion", Variant: variant, Cut: material}
			accept := func(question string) {
				r.Prior.History = append(r.Prior.History, exploration.HistoryEntry{Question: question, Answer: "我明白了。"})
			}
			check := func(question string, meme bool, state string) {
				t.Helper()
				r.Question = question
				input, err := json.Marshal(map[string]any{"question": question, "history": r.Prior.History})
				if err != nil {
					t.Fatal(err)
				}
				_, _, tr, err := prepare(r, "base", string(input))
				if err != nil || slices.Contains(tr.Flat, "meme") != meme || slices.Contains(tr.Related, "meme") != meme ||
					!slices.Contains(tr.Selected, "detail") {
					t.Fatalf("%q selected %+v: %v", question, tr, err)
				}
				if variant != "C" && state != "" && !strings.Contains(tr.State, state) {
					t.Fatalf("%q did not record the topic switch: %q", question, tr.State)
				}
				if (variant == "C" || state == "") && strings.Contains(tr.State, "转入正题") {
					t.Fatalf("%q unexpectedly recorded a topic switch: %q", question, tr.State)
				}
			}
			accept("柜台那个笑话真有意思。")
			check("说真的，这个笑话还挺好笑。", true, "")
			check("说真的，当时我有点怕柜台那道裂纹。", true, "")
			check("听见响声我有点怕，柜台上还有什么？", true, "")

			const pivot = "说真的，这种人我反而有点怕。"
			check(pivot, false, "转入正题（本轮）")
			accept(pivot)
			check("我想知道柜台裂纹是怎么回事。", false, "转入正题（读者第2轮）")
			check("现在可以继续开玩笑了，说说柜台。", true, "可接梗（本轮）")

			r.Prior.History = nil
			accept("先别说笑了，看看柜台。")
			check(pivot, false, "停梗（读者第1轮）")
		})
	}
}
