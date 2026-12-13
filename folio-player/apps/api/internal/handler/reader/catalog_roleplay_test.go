package reader

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"folio.local/agent/roleplay"
)

func TestCatalogRelease(t *testing.T) {
	p := roleplayScope{work: "work", chapter: "chapter", region: "cn"}
	raw := `{"work":{"slug":"work","revision":1},"chapter":{"slug":"chapter","read_state":"readable","episode":9},"scene":{"slug":"one","chapter_slug":"chapter","title":"线索","text":"原文"},"scene_cast":[{"slug":"a","name":"甲"}]}`
	at := time.Now()
	pub, err := p.catalogPublication([]byte(raw), "one", at)
	if err != nil || pub.Aired("global", at) || pub.Aired("cn", at.Add(-time.Minute)) || !pub.Aired("cn", at) || pub.Scenes[0].CharacterName != "甲" {
		t.Fatalf("unexpected publication: %+v %v", pub, err)
	}
	next, err := p.catalogPublication([]byte(strings.Replace(raw, "原文", "修订", 1)), "one", at)
	if err != nil || pub.Revision == next.Revision {
		t.Fatal("reader must restart after revision")
	}
	for _, v := range []string{"readable", "chapter_slug", "scene_cast"} {
		if _, err := p.catalogPublication([]byte(strings.Replace(raw, v, "withdrawn", 1)), "one", at); err == nil {
			t.Fatal(v)
		}
	}
	for _, k := range []string{"CONTENT_API_URL", "ROLEPLAY_CONTENT_API_URL", "ROLEPLAY_PILOT_EPISODES", "ROLEPLAY_ENABLED"} {
		t.Setenv(k, "")
	}
	for _, release := range []string{"", "work/chapter/one@bad", "work/another/one@2026-01-02T00:00:00Z"} {
		t.Setenv("ROLEPLAY_CATALOG_RELEASES", release)
		if _, err := p.readerPublication(context.Background(), nil); !errors.Is(err, roleplay.ErrPublicationUnavailable) {
			t.Fatal(err)
		}
	}
}
