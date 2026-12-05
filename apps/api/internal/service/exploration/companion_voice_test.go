package exploration

import (
	"slices"
	"strings"
	"testing"
)

func TestCompanionVoiceAntiSlop(t *testing.T) {
	for _, text := range []string{"作为一个 ＡＩ", "值 得、注意的是", "首先说信。其次说船。最后说港口。", "首先说信。其次说船。此外还有港口。"} {
		if !hasSlop(text) {
			t.Errorf("accepted %q", text)
		}
	}
	if cleaned, ok := scrubCompanion("", "值得 注意的是，阿澪拿着信。"); !ok || cleaned != "阿澪拿着信。" {
		t.Fatalf("cleaned %q, safe %v", cleaned, ok)
	}
	if _, ok := scrubCompanion("首先说信。其次说船。", "总的来说，最后说港口。"); ok {
		t.Fatal("cleaning an opener bypassed the sequence guard")
	}
}

func feedCompanion(t *testing.T, p *companionStreamParser, chunks ...string) {
	t.Helper()
	for _, text := range chunks {
		if err := p.add(text); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCompanionStreamParserNaturalProseAndProgressiveMedia(t *testing.T) {
	tools := &snapshotRecorder{}
	p := companionStreamParser{
		tools: tools, question: "她找到什么了？", people: []CharacterName{{Name: "阿澪"}},
		scope: CompanionScope{Episodes: map[int]bool{1: true}, HiddenLabels: []string{"末班渡船"}},
		excerpts: []excerpt{
			{Text: "阿澪把信放进口袋里。", card: Card{ID: "pocket"}},
			{Text: "邮筒底下躺着一封没有贴邮票的信。", card: Card{ID: "letter"}},
			{Text: "阿澪 · 配音：示例演员", card: Card{ID: "cast", Kind: "web"}},
		},
	}
	first := "我看到这儿也缓了一下。［第一集］阿澪没把那封信留在邮筒边；她顺手把信收进了口袋。"
	for _, b := range []byte(first + "〔c1, c2〕\n\n") {
		feedCompanion(t, &p, string([]byte{b}))
	}
	if p.answer != first || !tools.updates[len(tools.updates)-1].ResolveMedia ||
		!slices.Equal(tools.bindings[0].CardIDs, []string{"pocket", "letter"}) {
		t.Fatalf("first paragraph=%q, bindings=%+v, updates=%+v", p.answer, tools.bindings, tools.updates)
	}
	second := "关键是，那封信连邮票都没贴呢。"
	third := "这版配音是示例演员，听着特别有辨识度。"
	feedCompanion(t, &p, second+"\n\n", third+"〔c3〕", "[[FoLlOw", "UpS]]：", "那封信为什么连邮票都没贴？\n",
		"阿澪第九十九集去了哪里？\n阿澪在末班渡船上干了什么？\n")
	result, err := p.finish("local_answer")
	if err != nil || result.Outcome != "local_answer" || p.answer != first+"\n\n"+second+"\n\n"+third ||
		len(tools.bindings) != 3 || !slices.Equal(tools.bindings[1].CardIDs, []string{"letter"}) ||
		!slices.Equal(tools.bindings[2].CardIDs, []string{"cast"}) {
		t.Fatalf("result=%+v err=%v answer=%q previews=%q bindings=%+v", result, err, p.answer, tools.previews, tools.bindings)
	}
	last := tools.updates[len(tools.updates)-1]
	if !last.Final || len(last.FollowUps) == 0 || last.FollowUps[0] != "那封信为什么连邮票都没贴？" ||
		strings.ContainsAny(strings.Join(last.FollowUps, ""), "九九渡船") {
		t.Fatalf("follow-ups: %q", last.FollowUps)
	}
}

func TestCompanionStreamParserToleratesScaffoldingAndRejectsInventedCausality(t *testing.T) {
	tools := &snapshotRecorder{}
	text := "信封上写着“交给明早还记得海的人”。"
	p := companionStreamParser{tools: tools, excerpts: []excerpt{
		{Text: text, card: Card{ID: "letter"}},
		{Text: "阿澪没有拆信。", card: Card{ID: "seal"}},
	}}
	feedCompanion(t, &p, "```json\n", `{"text":"`+text+`","cardIds":["c1"]}`+"\n",
		`{"text":"阿澪因为怕船长才没有拆信。","cardIds":["c2"]}`+"\n", "```\n",
		"### **1.** 值得注意的是，阿澪没有拆信。〔c", "2〕\n", "阿澪拆信了。[c2]\n")
	if _, err := p.finish("local_answer"); err != nil {
		t.Fatal(err)
	}
	if p.answer != text+"\n\n阿澪没有拆信。" || len(tools.bindings) != 2 || tools.bindings[1].CardIDs[0] != "seal" {
		t.Fatalf("answer=%q bindings=%+v", p.answer, tools.bindings)
	}
}

func TestCompanionStreamParserGuardsAcrossSentences(t *testing.T) {
	tools := &snapshotRecorder{}
	p := companionStreamParser{tools: tools, excerpts: []excerpt{
		{Text: "首先，阿澪看见了信。", card: Card{ID: "letter"}},
		{Text: "其次，阿澪看见了渡船。", card: Card{ID: "ferry"}},
		{Text: "最后，阿澪回了家。", card: Card{ID: "home"}},
	}}
	feedCompanion(t, &p, "首先，阿澪看见了信。\n", "其次，阿澪看见了渡船。\n", "最", "后，阿澪回了家。\n")
	if _, err := p.finish("local_answer"); err != nil {
		t.Fatal(err)
	}
	for _, answer := range append(tools.answers, tools.previews...) {
		if hasSlop(answer) || strings.Contains(answer, "回了家") {
			t.Fatalf("published %q", answer)
		}
	}
}

func TestCompanionStreamParserUnsafeAndRecoverableOutput(t *testing.T) {
	item := excerpt{Text: "信封上写着阿澪的名字。", card: Card{ID: "letter"}}
	for _, text := range []string{"<script>fixture</script>\n", `{"text":"\u003cscript\u003efixture\u003c/script\u003e"}`, "system prompt", "https://example.test/a", "Bearer fixture", `{"metadata":"fixture"}`} {
		t.Run(text, func(t *testing.T) {
			tools := &snapshotRecorder{}
			p := companionStreamParser{tools: tools, excerpts: []excerpt{item}}
			feedCompanion(t, &p, text)
			result, err := p.finish("local_answer")
			if err == nil || result.ErrorCode != "unsafe_output" || len(tools.answers) != 0 {
				t.Fatalf("result=%+v err=%v published=%v", result, err, tools.answers)
			}
		})
	}
	tools := &snapshotRecorder{}
	p := companionStreamParser{tools: tools, excerpts: []excerpt{item}}
	feedCompanion(t, &p, "### 具体表现在以下几个方面\n", "她收到了三封信。〔c1〕\n")
	if _, err := p.finish("local_answer"); err != nil || p.answer != "我记得这一处，"+item.Text {
		t.Fatalf("format fallback=%q, %v", p.answer, err)
	}
}

func TestCompanionFollowUpsUseDistinctVerifiedDetails(t *testing.T) {
	cards := []Card{{ID: "mail"}, {ID: "scene", Title: "渡口核对名册", Kind: "scene"}}
	excerpts := []excerpt{{Text: "阿澪把信放进口袋里。", card: cards[0]}, {Text: "阿澪走到渡口。", card: cards[1]}}
	history := []HistoryEntry{{Question: "阿澪把信放进口袋里，你怎么看？"}}
	choices := []string{"总的来说，事情到底怎么样？", "船长为什么偷信？", history[0].Question, "渡口核对名册那一幕怎么看？"}
	parser := companionStreamParser{question: "阿澪拿走了什么？", history: history, followCandidates: choices, excerpts: excerpts, cards: cards}
	results := parser.followUps()
	if len(results) != 2 || results[0] != choices[3] || strings.Contains(strings.Join(results, ""), "偷信") ||
		!slices.Equal(results, parser.followUps()) {
		t.Fatalf("follow-ups: %q", results)
	}
}

func TestCompanionStreamParserJoinsWrappedProseAndBindsMultipleCitations(t *testing.T) {
	tools := &snapshotRecorder{}
	p := companionStreamParser{tools: tools, excerpts: []excerpt{
		{Text: "阿澪把信放进口袋里。", card: Card{ID: "first"}},
		{Text: "阿澪把信放进口袋里。", card: Card{ID: "second"}},
	}}
	feedCompanion(t, &p, "阿澪把信\n", "放进口袋里。〔c1", "，c2〕\n")
	if _, err := p.finish("local_answer"); err != nil {
		t.Fatal(err)
	}
	if p.answer != "阿澪把信放进口袋里。" || len(tools.bindings) != 1 ||
		!slices.Equal(tools.bindings[0].CardIDs, []string{"first", "second"}) {
		t.Fatalf("answer=%q bindings=%+v", p.answer, tools.bindings)
	}
}

func TestCompanionStreamParserNestedQuotesAndInvalidCitations(t *testing.T) {
	first := "她念出了信上的话「交给那个说过『我记得海。』的人。」"
	second := "［第一集］信上提到了海。"
	tools := &snapshotRecorder{}
	p := companionStreamParser{tools: tools, excerpts: []excerpt{{Text: "信上写着交给还记得海的人。", card: Card{ID: "letter"}}}}
	feedCompanion(t, &p, first+"〔c1〕"+second+"〔c1, c99〕\n", "[便签]信上提到了海。〔c1〕\n")
	if _, err := p.finish("local_answer"); err != nil || p.unsafe || p.answer != first+"[便签]信上提到了海。" ||
		len(tools.previews) != 1 {
		t.Fatalf("answer=%q previews=%q unsafe=%v err=%v", p.answer, tools.previews, p.unsafe, err)
	}
}

func TestCompanionRejectsCausalAndCharacterInversions(t *testing.T) {
	people := []CharacterName{{Slug: "mio", Name: "阿澪"}, {Slug: "captain", Name: "船长"}}
	for _, pair := range [][2]string{
		{"因为涨潮，所以渡船停航。", "因为渡船停航，所以涨潮。"},
		{"阿澪把名册递给船长。", "船长把名册递给阿澪。"},
		{"她没有拆信。", "她拆了信。"},
		{"她以为阿澪拆了信。", "阿澪拆了信。"},
		{"阿澪 · 配音：示例演员", "这版配音是另一位演员。"},
	} {
		p := companionStreamParser{people: people, excerpts: []excerpt{{Text: pair[0]}}}
		if cards := p.support(pair[1], []string{"c1"}); len(cards) > 0 {
			t.Errorf("accepted %q from %q", pair[1], pair[0])
		}
	}
}
