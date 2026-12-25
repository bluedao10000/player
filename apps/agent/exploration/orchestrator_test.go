package exploration

import (
	"folio.local/apps/agent/companion"
	"testing"
)

func TestPublicSearchUsesEditionCoverageOrWorkOnly(t *testing.T) {
	base := &companion.Base{Characters: []companion.Character{{ID: "maomao", Name: "猫猫", Aliases: []string{"小猫"}}}, Production: []companion.ProductionFact{{Fact: companion.Fact{Text: "猫猫的声优是悠木碧"}, Topic: "voice", Entity: "悠木碧", Edition: "第三季"}}}
	c := Context{Edition: "第三季", Position: Position{Kind: "work"}, Base: base, Index: []EpisodeIndex{{Chapter: "one"}}}
	for _, test := range []struct{ question, want string }{
		{"小猫的声优是谁？", ""},
		{"这集前因后果？", ""},
		{"导演是谁？我的邮箱是 a@example.com", "导演"},
		{"小猫的声优最近换了吗？", "猫猫 声优"},
		{"最近有什么新动态，有官方公告吗？", "续作定档与近期动态"},
	} {
		if got := searchTopic(test.question, c); got != test.want {
			t.Errorf("%q: %q want %q", test.question, got, test.want)
		}
	}
	c.Index = nil
	if got := searchTopic("好看吗？", c); got == "" {
		t.Fatal("work-only did not request public background")
	}
}

func TestModelEvidenceKeepsCitationAliasesAndExternalAttribution(t *testing.T) {
	passage := Reference{Citation: "c4", Card: Card{ID: "episode/story/paragraph", Text: "她把信收起来。"}}
	material := Context{Passages: []Reference{passage}, Sources: []Reference{
		{Citation: "c1", Ref: "s1", Card: Card{EvidenceIDs: []string{passage.Card.ID}, Text: passage.Card.Text}},
		{Citation: "c2", Ref: "s2", Card: Card{Kind: "evidence", Href: "/work/story/scene/mailbox", Text: "邮筒旁的信。"}},
		{Citation: "c3", Card: Card{Kind: "web", Source: "发行方", PublishedAt: "2026-12-01", Text: "更新公告。"}},
		passage,
	}}
	passages, references := evidenceForModel(material)
	if len(passages) != 1 || passages[0].Citation != "c4" || passages[0].Text != passage.Card.Text ||
		len(references) != 3 || references[0].Citation != "c1" || references[0].Passage != "c4" || references[0].Text != "" ||
		references[1].Kind != "scene" || references[1].Text == "" ||
		references[2].Publisher != "发行方" || references[2].PublishedAt != "2026-12-01" {
		t.Fatalf("prompt evidence passages=%+v references=%+v", passages, references)
	}
}

func TestModelPackUsesReadableCitationMarkers(t *testing.T) {
	episode := companion.Episode{SearchTags: []string{"鱼鳞"}, Body: companion.EpisodeBody{
		Scenes: []companion.Scene{{ID: "letter", SceneRef: "still", Action: "她把信收起来。", SourceRefs: []string{"passage", "unavailable"}}},
		Topics: []companion.Topic{{Question: "门口的邮筒是什么颜色？"}},
	}}
	raw, err := packForModel(episode, map[string]string{"still": "c1", "passage": "c3"})
	if err != nil || string(raw) != `{"body":{"chain":null,"clues":null,"contrasts":null,"scenes":[{"action":"她把信收起来。","scene_ref":"c1","source_refs":["c3"]}]},"summary":""}` {
		t.Fatalf("model pack=%s, err=%v", raw, err)
	}
}
