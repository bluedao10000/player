package knowledge

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// Verify the media instruction against this edition's template and the captured sentences
// before it becomes a durable production job. Older templates can have one reference and no anchor.
func validateConfiguredArt(spec episodeSpec, previous, template json.RawMessage, narrativeKind string, narrative, official []string, starts []int) error {
	type reference struct{ ReferenceURL, SourceSHA string }
	var original reference
	var refs struct{ PortraitReferences map[string]reference }
	var art struct {
		reference
		Character, ReferenceName, Brief, Placement string
		Box                                        json.RawMessage
		Companion                                  *struct {
			reference
			Character, Name string
			Box             json.RawMessage
		}
		Anchor *struct {
			Chapter, Scene, Place, Source, Quote string
			Cast                                 []string
		}
	}
	if json.Unmarshal(previous, &original) != nil || json.Unmarshal(template, &refs) != nil || json.Unmarshal(spec.Art, &art) != nil {
		return errors.New("图片参考记录无效")
	}
	var cast []string
	people := map[string]planCast{}
	for _, person := range spec.People {
		if person.Beat == spec.SceneBeat {
			cast = append(cast, person.Name)
			people[person.Slug] = person
		}
	}
	expected := original
	if len(refs.PortraitReferences) > 0 {
		expected = refs.PortraitReferences[art.Character]
		name := people[art.Character].Name
		if name == "" || !strings.Contains(art.Brief, name) || (art.ReferenceName != "" && art.ReferenceName != name) {
			return errors.New("场景人物、段落和肖像不一致")
		}
	} else if art.Character != "" || art.ReferenceName != "" || art.Companion != nil {
		return errors.New("场景缺少与人物匹配的参考菜单")
	}
	if expected != art.reference || expected.ReferenceURL == "" || len(art.Box) != 0 {
		return errors.New("生成配置改变了已登记的图片参考")
	}
	if other := art.Companion; other != nil {
		name := people[other.Character].Name
		if other.Character == art.Character || name == "" || name != other.Name || !strings.Contains(art.Brief, name) ||
			other.reference != refs.PortraitReferences[other.Character] || other.SourceSHA == "" || other.SourceSHA == expected.SourceSHA || len(other.Box) != 0 {
			return errors.New("同场人物与第二张参考不一致")
		}
	}
	anchor := art.Anchor
	if anchor == nil && art.Companion == nil && art.Placement == "" {
		return nil
	}
	if anchor == nil || art.Placement != "scene" || anchor.Chapter != spec.Slug || anchor.Scene != spec.SceneSlug ||
		anchor.Place != spec.Place || !slices.Equal(anchor.Cast, cast) || strings.TrimSpace(anchor.Quote) == "" {
		return errors.New("画面范围与已核实的场景不一致")
	}
	if art.Character != "" && !strings.Contains(anchor.Quote, people[art.Character].Evidence) ||
		art.Companion != nil && !strings.Contains(anchor.Quote, people[art.Companion.Character].Evidence) {
		return errors.New("图中人物的已核实出场原句与画面原文不一致")
	}
	index := spec.SceneBeat - 1
	start := starts[index]
	end := len(narrative)
	if index+1 < len(starts) {
		end = starts[index+1]
	}
	matches := func(kind string, number int, text string) bool {
		return anchor.Source == fmt.Sprintf("%s-%d#%d", kind, spec.Number, number) && anchor.Quote == text
	}
	for i := start; i < end; i++ {
		if matches(narrativeKind, i+1, narrative[i]) {
			return nil
		}
	}
	n := spec.Beats[index].OfficialSentence
	if n > 0 && n <= len(official) && matches("official", n, official[n-1]) {
		return nil
	}
	return errors.New("图片原文与当前段落的来源定位不一致")
}
