package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"folio.local/apps/agent/roleplay"
)

func TestVoiceSamplesUsesOnlySpecifiedCastAndChapter(t *testing.T) {
	for _, tc := range []struct {
		work, chapter, character, locale string
		want                             []string
	}{
		{"harbor-frequency", "episode-2", "wen-xi", "zh-CN", []string{"你先拿干的那头。", "盒盖还能合上，再压一会儿。", "那张纸我没收走。"}},
		{"unlit-platform", "episode-3", "ellis-vale", "en", []string{"The blank is doing useful work.", "I would keep a copy of the crease.", "That field will take a name when we have one."}},
	} {
		t.Run(tc.work, func(t *testing.T) {
			file := filepath.Join("testdata", "weekly", tc.work, "transcripts.json")
			source, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			var fromFile, fromStdin bytes.Buffer
			if err := voiceSamples([]string{tc.work, tc.chapter, tc.character, file}, nil, &fromFile); err != nil {
				t.Fatal(err)
			}
			if err := voiceSamples([]string{tc.work, tc.chapter, tc.character, "-"}, bytes.NewReader(source), &fromStdin); err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(fromFile.Bytes(), fromStdin.Bytes()) {
				t.Fatal("a file and stdin produced different samples")
			}
			var voice roleplay.Voice
			if err := json.Unmarshal(fromFile.Bytes(), &voice); err != nil {
				t.Fatal(err)
			}
			if voice.Locale != tc.locale || voice.Validate(tc.chapter) != nil || len(voice.Habits)+len(voice.AvoidPhrases) != 0 {
				t.Fatalf("invalid Voice JSON: %s", &fromFile)
			}
			var texts []string
			for _, sample := range voice.Samples {
				texts = append(texts, sample.Text)
				if sample.Chapter != tc.chapter || sample.Source != "/work/"+tc.work+"/chapter/"+tc.chapter+"#paragraph-1" {
					t.Fatalf("incorrect source: %+v", sample)
				}
			}
			if !reflect.DeepEqual(texts, tc.want) {
				t.Fatalf("selected the wrong speech: %q", texts)
			}
		})
	}
}

func TestVoiceSamplesRanksDistinctSpeechWithSpeakerSpecificFragments(t *testing.T) {
	var lines []voiceLine
	target := []string{"Check that clock.", "Read the board.", "Wait by the door.", "Tell me plainly.", "Tell me first.",
		"All right, keep the cup.", "All right, sit here.", "All right, leave it open."}
	for _, text := range target {
		lines = append(lines, voiceTestLine("speaker", text))
	}
	for _, text := range []string{"Tell me later.", "Tell me now.", "Tell me twice.", "Tell me slowly."} {
		lines = append(lines, voiceTestLine("other", text))
	}
	for range 6 {
		lines = append(lines, voiceTestLine("speaker", "Wait by the door!"))
	}
	var fromFirst, fromSecond bytes.Buffer
	run := func(out *bytes.Buffer) {
		t.Helper()
		if err := voiceSamples([]string{"pilot", "episode-1", "speaker", "-"}, voiceTestTranscript(t, "en", lines), out); err != nil {
			t.Fatal(err)
		}
	}
	run(&fromFirst)
	run(&fromSecond)
	if !bytes.Equal(fromFirst.Bytes(), fromSecond.Bytes()) {
		t.Fatal("ranking changed across identical runs")
	}
	var voice roleplay.Voice
	if err := json.Unmarshal(fromFirst.Bytes(), &voice); err != nil {
		t.Fatal(err)
	}
	var selected []string
	for _, sample := range voice.Samples {
		selected = append(selected, sample.Text)
	}
	want := []string{target[0], target[1], target[5], target[6], target[7]}
	if !reflect.DeepEqual(selected, want) {
		t.Fatalf("did not prefer recurring speaker-specific fragments: %q", selected)
	}
}

func TestVoiceSamplesRejectsUnscopedOrIncompleteMaterial(t *testing.T) {
	for _, tc := range []struct {
		name, locale, work, chapter, speaker, err string
		edit                                      func([]voiceLine) []voiceLine
	}{
		{"wrong work", "en", "elsewhere", "episode-1", "speaker", "source anchor", nil},
		{"unknown chapter", "en", "pilot", "episode-9", "speaker", "missing from the transcript", nil},
		{"wrong speaker", "en", "pilot", "episode-1", "stranger", "transcript cast", nil},
		{"unknown locale", "es", "pilot", "episode-1", "speaker", "unsupported transcript locale", nil},
		{"mismatched script", "zh-CN", "pilot", "episode-1", "speaker", "short, single-line speech", nil},
		{"source without anchor", "en", "pilot", "episode-1", "speaker", "source anchor", func(lines []voiceLine) []voiceLine {
			lines[1].Source = "/work/pilot/chapter/episode-1"
			return lines
		}},
		{"future source", "en", "pilot", "episode-1", "speaker", "source anchor", func(lines []voiceLine) []voiceLine {
			lines[1].Source = "/work/pilot/chapter/episode-2#paragraph-1"
			return lines
		}},
		{"long speech", "en", "pilot", "episode-1", "speaker", "short, single-line speech", func(lines []voiceLine) []voiceLine {
			lines[1].Text = strings.Repeat("long ", 40)
			return lines
		}},
		{"future and blank are never padding", "en", "pilot", "episode-1", "speaker", "three to five", func(lines []voiceLine) []voiceLine {
			lines[2].Text = "   "
			return lines
		}},
		{"punctuation duplicates do not pad the sample count", "en", "pilot", "episode-1", "speaker", "three to five", func(lines []voiceLine) []voiceLine {
			lines[2].Text = "THE FIRST REPLY!"
			return lines
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			lines := []voiceLine{voiceTestLine("speaker", "The first reply."), voiceTestLine("speaker", "The second reply."),
				voiceTestLine("speaker", "The third reply."), voiceTestLine("other", "A different speaker replies.")}
			if tc.edit != nil {
				lines = tc.edit(lines)
			}
			var out bytes.Buffer
			err := voiceSamples([]string{tc.work, tc.chapter, tc.speaker, "-"}, voiceTestTranscript(t, tc.locale, lines), &out)
			if err == nil || !strings.Contains(err.Error(), tc.err) || out.Len() != 0 {
				t.Fatalf("expected %q and no output, got %v and %s", tc.err, err, &out)
			}
		})
	}
}

func voiceTestLine(speaker, text string) voiceLine {
	return voiceLine{Character: speaker, Text: text, Source: "/work/pilot/chapter/episode-1#paragraph-1"}
}

func voiceTestTranscript(t *testing.T, locale string, lines []voiceLine) io.Reader {
	t.Helper()
	transcript := map[string]any{
		"locale": locale,
		"cast":   []map[string]string{{"id": "speaker"}, {"id": "other"}},
		"episodes": map[string]any{
			"episode-1": map[string]any{"onRecordBeforeChat": lines, "chatOpens": "An opening line.",
				"observedAfterChat": "An observed after-chat line."},
			"episode-2": map[string]any{"onRecordBeforeChat": []voiceLine{
				{Character: "speaker", Text: "A future line.", Source: "/work/pilot/chapter/episode-2#paragraph-1"},
			}},
		},
	}
	body, err := json.Marshal(transcript)
	if err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(body)
}
