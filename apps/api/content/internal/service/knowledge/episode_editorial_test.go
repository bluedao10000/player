package knowledge

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio.local/apps/agent/roleplay"
)

const fixtureRoot = "../../../cmd/knowledge-content/testdata"

func loadPilotDraft(t *testing.T, path string) EpisodeDraftBody {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var draft EpisodeDraftBody
	if err := json.Unmarshal(data, &draft); err != nil {
		t.Fatal(err)
	}
	return draft
}

func TestWeeklyOriginalPilotSources(t *testing.T) {
	for _, work := range []string{"harbor-frequency", "unlit-platform"} {
		t.Run(work, func(t *testing.T) {
			root := filepath.Join(fixtureRoot, "weekly", work)
			var transcript struct {
				Origin   string
				Locale   string
				Episodes map[string]struct {
					OnRecordBeforeChat []struct{ Character, Source, Text string }
				}
			}
			source, err := os.ReadFile(filepath.Join(root, "transcripts.json"))
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(source, &transcript); err != nil {
				t.Fatal(err)
			}
			if transcript.Origin != "original-local-fixture" {
				t.Fatalf("unexpected provenance %q", transcript.Origin)
			}
			for index := 1; index <= 3; index++ {
				chapter := fmt.Sprintf("episode-%d", index)
				t.Run(chapter, func(t *testing.T) {
					draft := loadPilotDraft(t, filepath.Join(root, chapter+".json"))
					p := roleplay.Publication{Work: work, Chapter: chapter, Episode: draft.Episode,
						Regions: draft.Regions, Scenes: draft.Scenes, Editorial: draft.Editorial}
					if err := validateEpisode(p); err != nil {
						t.Fatal(err)
					}
					if draft.Reading == nil || len(draft.Reading.Paragraphs) != 2 || draft.Episode != index ||
						len(draft.Scenes) != 2 || len(draft.Regions) != 1 || draft.Regions["cn"].IsZero() {
						t.Fatal("pilot draft requires two paragraphs and two scenes for cn")
					}
					episode := transcript.Episodes[chapter]
					for _, scene := range p.Scenes {
						if scene.Voice == nil || scene.Voice.Locale != transcript.Locale {
							t.Fatalf("scene %q lacks its language's voice samples", scene.ID)
						}
						for _, sample := range scene.Voice.Samples {
							if sample.Source != "/work/"+work+"/chapter/"+chapter+"#paragraph-1" {
								t.Fatalf("sample source misses the current scene: %s", sample.Source)
							}
							found := false
							for _, original := range episode.OnRecordBeforeChat {
								if original.Character == scene.Character && original.Text == sample.Text && original.Source == sample.Source {
									found = true
									break
								}
							}
							if !found {
								t.Fatalf("sample lacks an exact same-speaker source before chat: %s", sample.Text)
							}
						}
					}
					visible := p.ReaderEditorial()
					if len(visible.Commentary) != 1 {
						t.Fatal("expected one visible commentary")
					}
					commentary := visible.Commentary[0]
					scene, found := p.Scene(commentary.SceneID)
					if !found || commentary.Question != scene.Prompt || !nonblank(commentary.Hook) ||
						commentary.Text == commentary.Payoff || len(commentary.PayoffEvidence) != 1 ||
						commentary.PayoffEvidence[0].URL != "/work/"+work+"/chapter/"+chapter+"#paragraph-2" {
						t.Fatalf("commentary does not link the current payoff and reader's question: %+v", commentary)
					}
					if index > 1 && (len(commentary.SetupEvidence) != 0 || len(visible.Followups) != 1 ||
						visible.Followups[0].Chapter != fmt.Sprintf("episode-%d", index-1) ||
						visible.Followups[0].Revision != 1 || visible.Followups[0].PredictionIndex != 0 ||
						len(visible.Followups[0].Evidence) == 0) {
						t.Fatalf("prior context or previous prediction is not scoped correctly: %+v", visible)
					}
				})
			}
		})
	}
}

func TestEpisodeRejectsMislabeledEvidenceAndInvalidSceneDetails(t *testing.T) {
	fixture := func() roleplay.Publication {
		draft := loadPilotDraft(t, filepath.Join(fixtureRoot, "weekly", "harbor-frequency", "episode-1.json"))
		return roleplay.Publication{Work: "harbor-frequency", Chapter: "episode-1", Episode: draft.Episode,
			Regions: draft.Regions, Scenes: draft.Scenes, Editorial: draft.Editorial}
	}
	for _, test := range []struct {
		name, message string
		edit          func(*roleplay.Publication)
	}{
		{"unknown interaction", "invalid interaction", func(p *roleplay.Publication) { p.Scenes[0].Interaction = "friendly" }},
		{"few samples", "three to five", func(p *roleplay.Publication) { p.Scenes[0].Voice.Samples = p.Scenes[0].Voice.Samples[:2] }},
		{"mislabeled future voice source", "voice sample", func(p *roleplay.Publication) {
			p.Scenes[0].Voice.Samples[0].Source = "/work/harbor-frequency/chapter/episode-2#paragraph-1"
		}},
		{"source on witnessed knowledge", "only for heard", func(p *roleplay.Publication) {
			p.Scenes[0].Knowledge = append(p.Scenes[0].Knowledge, roleplay.Knowledge{Kind: "witnessed", Text: "灯塔亮着。", Source: "旁人"})
		}},
		{"missing scene", "existing scene", func(p *roleplay.Publication) { p.Editorial.Commentary[0].SceneID = "absent" }},
		{"mislabeled future anchor", "chapter", func(p *roleplay.Publication) {
			p.Editorial.Commentary[0].PayoffEvidence[0].URL = "/work/harbor-frequency/chapter/episode-2#paragraph-2"
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			p := fixture()
			test.edit(&p)
			if err := validateEpisode(p); err == nil || !strings.Contains(err.Error(), test.message) {
				t.Fatalf("expected %q, got %v", test.message, err)
			}
		})
	}
}

func TestBebopPilotKeepsAuditedAnchorsAndOmitsUnverifiedSamples(t *testing.T) {
	draft := loadPilotDraft(t, filepath.Join(fixtureRoot, "bebop-episode-1.json"))
	p := roleplay.Publication{Work: "cowboy-bebop-tv", Chapter: "asteroid-blues", Episode: draft.Episode,
		Regions: draft.Regions, Scenes: draft.Scenes, Editorial: draft.Editorial}
	if err := validateEpisode(p); err != nil {
		t.Fatal(err)
	}
	for _, scene := range p.Scenes {
		if scene.Voice != nil || scene.Interaction != roleplay.Intrigue {
			t.Fatalf("unexpected scene configuration: %+v", scene)
		}
	}
}

func TestGlobalEpisodeSchedule(t *testing.T) {
	draft := loadPilotDraft(t, filepath.Join(fixtureRoot, "weekly", "harbor-frequency", "episode-1.json"))
	p := roleplay.Publication{Work: "harbor-frequency", Chapter: "episode-1", Episode: draft.Episode, Scenes: draft.Scenes, Editorial: draft.Editorial}
	for _, tc := range []struct {
		regions []string
		ok      bool
	}{
		{[]string{"global"}, true}, {[]string{"cn", "global"}, true}, {[]string{"jp"}, true},
		{[]string{"global", "jp"}, false}, {[]string{"cn", "unknown"}, false},
	} {
		p.Regions = map[string]time.Time{}
		for _, region := range tc.regions {
			p.Regions[region] = time.Now()
		}
		if err := validateEpisode(p); (err == nil) != tc.ok {
			t.Fatalf("regions %v: %v", tc.regions, err)
		}
	}
}
