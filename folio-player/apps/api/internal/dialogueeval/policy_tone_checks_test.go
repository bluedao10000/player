package dialogueeval

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/exploration"
)

func TestPolicyToneFollowsWhatTheReaderIsSaying(t *testing.T) {
	material := cut{Cards: []hint{
		{ID: "detail", Kind: "fact", Text: "台阶比门槛高。", Keywords: []string{"台阶"}, Source: "/approved"},
		{ID: "joke", Kind: "meme", Text: "读者拿台阶的落差打趣。", Keywords: []string{"台阶"}, Source: "/approved"},
	}}
	for _, test := range []struct {
		question string
		state    string
	}{
		{"台阶这个梗真好笑。", ""},
		{"我怕是又嗑上头了，台阶这一幕真好笑。", ""},
		{"我怕不是得抢个前排，近点看台阶。", ""},
		{"台阶这件事，我有点笑不出来。", "转入正题（本轮）"},
		{"我是在担心她呀，台阶这么高。", "转入正题（本轮）"},
		{"其实现在我挺难受，看到那个台阶了。", "转入正题（本轮）"},
		{"别拿这个开玩笑，台阶有多高？", "停梗（本轮）"},
		{"不要再拿她打趣了，看看台阶吧。", "停梗（本轮）"},
		{"先别嗑了好不好，就说台阶。", "停梗（本轮）"},
		{"别拿这事开玩笑行吗，那个台阶差点让人摔着。", "停梗（本轮）"},
		{"不开玩笑了，仔细看台阶。", "停梗（本轮）"},
		{"她说，先别玩梗了。台阶这里拍得很好笑。", ""},
		{"她说：“说真的，我很担心；别玩梗了。”台阶这里拍得挺逗。", ""},
		{"她的原话是，我有点笑不出来。台阶那里我倒笑了。", ""},
		{"说真的，她说我有点怕。台阶这个笑话还行。", ""},
		{"说真的，那一幕当时我有点怕。台阶这回没那么吓人。", ""},
		{"She said, I'm worried. 台阶这个笑话还行。", ""},
		{"以前，我真有点担心她。台阶这回倒拍得挺好笑。", ""},
		{"我之前担心她，现在我笑不出来了，那个台阶好高。", "转入正题（本轮）"},
		{"我并不担心她，台阶这个梗还挺好笑。", ""},
		{"我不是在担心她，台阶这个梗还挺好笑。", ""},
		{"我担心不起来呀，台阶这一幕挺好笑。", ""},
		{"我没说，别玩梗了。台阶那一段继续聊。", ""},
	} {
		t.Run(test.question, func(t *testing.T) {
			r := request{Mode: "companion", Variant: "D", Question: test.question, Cut: material}
			_, _, tr, err := prepare(r, "base", `{}`)
			if err != nil || tr.State != test.state || slices.Contains(tr.Selected, "joke") != (test.state == "") ||
				!slices.Contains(tr.Selected, "detail") {
				t.Fatalf("%q selected %+v, want state %q: %v", r.Question, tr, test.state, err)
			}
		})
	}
}

func TestPolicyCompanionPivotsToCurrentDetails(t *testing.T) {
	const source = "/approved"
	material := cut{Source: source, Cards: []hint{
		{ID: "dock", Kind: "reading", Text: "一座平平无奇的小码头。", Keywords: []string{"码头"}, Source: source},
		{ID: "dock-joke", Kind: "meme", Text: "读者拿码头上的招牌打趣。", Keywords: []string{"码头", "招牌"}, Source: source},
		{ID: "city", Kind: "reading", Text: "进城原是件寻常事，守门之后却得等别人许可。", Keywords: []string{"进城"}, Source: source},
		{ID: "permit", Kind: "fact", Text: "登记录上没有她的名字。", Keywords: []string{"名册"}, Source: source},
		{ID: "stamp", Kind: "fact", Text: "名册旁有一枚印章。", Keywords: []string{"印章"}, Source: source},
	}, Links: []edge{
		{From: "city", To: "permit", Relation: "许可细节", Source: source},
		{From: "permit", To: "stamp", Relation: "邻近物件", Source: source},
	}}
	for _, variant := range []string{"C", "D", "E"} {
		t.Run(variant, func(t *testing.T) {
			r := request{Mode: "companion", Variant: variant, Cut: material}
			ask := func(question string) trace {
				t.Helper()
				r.Question = question
				input, err := json.Marshal(map[string]any{"question": question, "history": r.Prior.History})
				if err != nil {
					t.Fatal(err)
				}
				_, _, tr, err := prepare(r, "base", string(input))
				if err != nil {
					t.Fatal(err)
				}
				return tr
			}
			accept := func(question string) {
				r.Prior.History = append(r.Prior.History, exploration.HistoryEntry{Question: question, Answer: "我也注意到了。"})
			}
			const first = "码头挂的那块招牌也太好笑了。"
			if tr := ask(first); !slices.Contains(tr.Selected, "dock-joke") {
				t.Fatalf("missed the joke: %+v", tr)
			}
			accept(first)
			const pivot = "先别说笑了，进了一趟城都这么难？"
			tr := ask(pivot)
			want := []string{"city"}
			if variant == "E" {
				want = []string{"city", "permit"}
			}
			if !slices.Equal(tr.Selected, want) || !slices.Equal(tr.Flat, []string{"city"}) ||
				!slices.Equal(tr.Related, []string{"city", "permit"}) ||
				(variant != "C" && tr.State != "停梗（本轮）") {
				t.Fatalf("transition brought back the old joke or missed the new detail: %+v", tr)
			}
			accept(pivot)
			tr = ask("如果她没有登记呢？")
			if !slices.Equal(tr.Selected, want) || strings.Contains(tr.State, "码头") ||
				(variant != "C" && !strings.Contains(tr.State, "停梗（读者第2轮）")) {
				t.Fatalf("follow-up lost the current topic: %+v", tr)
			}
			tr = ask("她说，继续开玩笑吧。就说码头。")
			if slices.Contains(tr.Selected, "dock-joke") {
				t.Fatalf("a reported invitation reopened joking: %+v", tr)
			}
			tr = ask("现在可以拿这个开玩笑了，码头的招牌又出现了。")
			if !slices.Contains(tr.Selected, "dock-joke") || (variant != "C" && !strings.Contains(tr.State, "可接梗（本轮）")) {
				t.Fatalf("failed to resume joking: %+v", tr)
			}
			r.Prior.History = nil
			tr = ask("她要进一趟，城门外有人等。")
			if len(tr.Selected) != 0 {
				t.Fatalf("joined keywords across a clause boundary: %+v", tr)
			}
		})
	}
}
