package roleplay

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSceneEntryKeepsPrivateMaterialOut(t *testing.T) {
	scene := Scene{
		ID: "doorway", Character: "el", CharacterName: "El", ReaderIdentity: "visitor", Label: "Doorway", Prompt: "What's your next step?",
		Interaction: Intrigue, Voice: &Voice{Locale: "en", Samples: []VoiceSample{{Text: "A private line", Chapter: "ep-1", Source: "#line"}},
			Habits: []string{"Private habit"}, AvoidPhrases: []string{"Private phrase"}},
		Opening: "Private scene opening", Hesitation: "Private reluctance",
	}
	encoded, err := json.Marshal(scene.Entry())
	if err != nil {
		t.Fatal(err)
	}
	want := `{"id":"doorway","character":"el","characterName":"El","readerIdentity":"visitor","label":"Doorway","prompt":"What's your next step?"}`
	if string(encoded) != want {
		t.Fatalf("public entry = %s", encoded)
	}
}

func TestReaderCommentaryUsesCurrentChapterAnchors(t *testing.T) {
	local := Evidence{Label: "Ending", Chapter: "ep-2", URL: "#ending"}
	prior := Evidence{Label: "Earlier", Chapter: "ep-1", URL: "#earlier"}
	future := Evidence{Label: "Mislabeled link", Chapter: "ep-2", URL: "/work/demo/chapter/ep-3#surprise"}
	script := Evidence{Label: "Bad URL", Chapter: "ep-2", URL: "javascript:void(0)"}
	item := Commentary{
		Text: "A detail worth revisiting", Kind: Hype, Hook: "Wait for it", Setup: "Prior recap in words",
		Payoff: "An answer in this episode", Question: "How did you know?", SceneID: "doorway",
		SetupEvidence: []Evidence{prior, future, script}, PayoffEvidence: []Evidence{prior, future, local},
	}
	stale := item
	stale.SceneID = "absent"
	source := Publication{Work: "demo", Chapter: "ep-2", Scenes: []Scene{{ID: "doorway"}},
		Editorial: Editorial{Commentary: []Commentary{item, stale}}}
	visible := source.ReaderEditorial().Commentary
	if got := visible[0]; got.Kind != Hype || got.Setup != item.Setup || len(got.SetupEvidence) != 0 ||
		len(got.PayoffEvidence) != 1 || got.PayoffEvidence[0].URL != "/work/demo/chapter/ep-2#ending" ||
		len(got.Evidence) != 1 || got.Evidence[0] != got.PayoffEvidence[0] {
		t.Fatalf("incorrect public commentary: %+v", got)
	}
	if got := visible[1]; got.Kind != "" || got.SceneID != "" || got.Hook != "" || len(got.PayoffEvidence) != 0 {
		t.Fatalf("stale scene link exposed: %+v", got)
	}
	if source.Editorial.Commentary[0].PayoffEvidence[2].URL != "#ending" {
		t.Fatal("reader projection changed the editorial source")
	}
}

func TestVoiceSourceValidation(t *testing.T) {
	voice := Voice{Locale: "en", Samples: []VoiceSample{
		{Text: "Leave the door ajar.", Chapter: "ep-2", Source: "#opening"},
		{Text: "I had a lamp for that.", Chapter: "ep-2", Source: "#opening"},
		{Text: "Wait a little longer.", Chapter: "ep-2", Source: "#opening"},
	}}
	if err := voice.Validate("ep-2"); err != nil {
		t.Fatal(err)
	}
	voice.Samples[0].Source = "/work/demo/chapter/ep-3#after"
	if err := voice.Validate("ep-2"); err == nil || !strings.Contains(err.Error(), "source") {
		t.Fatalf("mislabeled future source accepted: %v", err)
	}
	voice.Samples[0] = VoiceSample{Text: "I HAD a lamp for that", Chapter: "ep-2", Source: "#opening"}
	if err := voice.Validate("ep-2"); err == nil {
		t.Fatal("punctuation and case alone do not make a distinct voice sample")
	}
}
