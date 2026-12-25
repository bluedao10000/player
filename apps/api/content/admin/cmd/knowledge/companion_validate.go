package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"folio.local/apps/api/content/internal/service/companion"
	jsonschema "github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed companion_schema/*.json
var packSchemas embed.FS

func compilePackSchemas() (map[string]*jsonschema.Schema, error) {
	compiler := jsonschema.NewCompiler()
	compiled := map[string]*jsonschema.Schema{}
	for _, kind := range []string{"base", "episode"} {
		name := "companion_schema/" + kind + ".json"
		raw, err := packSchemas.ReadFile(name)
		if err != nil {
			return nil, err
		}
		doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		if err = compiler.AddResource(name, doc); err != nil {
			return nil, err
		}
		compiled[kind], err = compiler.Compile(name)
		if err != nil {
			return nil, err
		}
	}
	return compiled, nil
}

var forbiddenTopic = regexp.MustCompile(`收藏|阅读位置|剧情试玩|私人剧情|预设分支|角色剧情|角色互动|最近读过|回到原文|回到故事|返回阅读|下一章|登场角色|在场人物|人物关系|本幕人物|· 人物|电子邮箱|六位|已完成|作品知识库|作品资料|浏览章节图集|本站收录|已收录第|我的探索|接着探索|问这部作品|问这一幕|探索作品|探索会话|新建探索|探索位置|探索记录|待配置|尚未生效|尚未开放|未通过审核|已购买|读者服务|我的读者账户|登录凭据|AI 场景插画|答案卡|世界观卡|篇章节|重新载入|重新连接|您`)
var numberedTopic = regexp.MustCompile(`(?:第\s*)?[0-9０-９]+\s*[集话話篇季]`)
var unspacedNumber = regexp.MustCompile(`[\p{Han}][0-9]|[0-9][\p{Han}]`)

func topicKey(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsPunct(r) || unicode.IsSpace(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, numberedTopic.ReplaceAllString(text, ""))
}

type packValidator struct {
	sources  map[string]companion.Source
	items    map[string]bool
	editions map[string]bool
	chapter  string
}

func (v packValidator) item(id string, refs []string) error {
	if strings.TrimSpace(id) == "" || v.items[id] {
		return fmt.Errorf("blank or repeated item %q", id)
	}
	v.items[id] = true
	for _, ref := range refs {
		s, ok := v.sources[ref]
		if !ok || !v.editions[s.Edition] || v.chapter != "" && s.Chapter != "" && s.Chapter != v.chapter {
			return fmt.Errorf("item %q has unavailable source %q for this edition/chapter", id, ref)
		}
	}
	return nil
}
func (v packValidator) facts(items []companion.Fact) error {
	for _, f := range items {
		if err := v.item(f.ID, f.SourceRefs); err != nil {
			return err
		}
	}
	return nil
}
func (v packValidator) topics(topics []companion.Topic, previous map[string]bool) error {
	seen := map[string]bool{}
	for _, t := range topics {
		key := topicKey(t.Question)
		if key == "" || seen[key] || previous[key] || forbiddenTopic.MatchString(t.Question) ||
			!(strings.HasSuffix(t.Question, "？") || strings.HasSuffix(t.Question, "！")) || strings.ContainsAny(t.Question, ",?!:;<>\n\r\t") || unspacedNumber.MatchString(t.Question) {
			return fmt.Errorf("duplicate or invalid reader topic %q", t.Question)
		}
		seen[key] = true
		for _, id := range t.ItemIDs {
			if !v.items[id] {
				return fmt.Errorf("topic %q refers to unknown item %q", t.Question, id)
			}
		}
	}
	return nil
}
func (v packValidator) validateBase(base companion.Base, m packMaterial) error {
	allowed := map[string]bool{}
	for _, member := range m.Members {
		allowed[member.Chapter] = true
	}
	n := len(base.HighlightEpisodes)
	if n < min(2, len(m.Members)) || n > min(3, len(m.Members)) {
		return fmt.Errorf("invalid highlight_episodes count")
	}
	for _, slug := range base.HighlightEpisodes {
		if !allowed[slug] {
			return fmt.Errorf("unknown or duplicate highlight episode %q", slug)
		}
		delete(allowed, slug)
	}
	if err := v.facts(append(slices.Clone(base.Pitch), base.WorldHooks...)); err != nil {
		return err
	}
	used := map[string]bool{}
	for _, p := range base.Predecessors {
		if !m.Predecessors[p.EditionID] || used[p.EditionID] {
			return fmt.Errorf("unconfirmed or duplicate predecessor %q", p.EditionID)
		}
		used[p.EditionID] = true
		prior := v
		prior.editions = map[string]bool{p.EditionID: true}
		if err := prior.facts(append(slices.Clone(p.Context), p.Relationships...)); err != nil {
			return err
		}
	}
	for edition := range m.Predecessors {
		if !used[edition] {
			return fmt.Errorf("missing predecessor %q", edition)
		}
	}
	for _, c := range base.Characters {
		if c.PortraitRef != "" && v.sources[c.PortraitRef].Person == "" {
			return fmt.Errorf("invalid portrait_ref %q", c.PortraitRef)
		}
		if err := v.facts(append(slices.Clone(c.Facets), c.Contrast...)); err != nil {
			return err
		}
	}
	for _, f := range base.Production {
		if f.Edition != m.Work.Edition {
			return fmt.Errorf("production fact %q uses a different edition", f.ID)
		}
		if err := v.item(f.ID, f.SourceRefs); err != nil {
			return err
		}
	}
	return v.topics(base.Topics, nil)
}

// Published passages can substantiate a scene description without having a
// published scene page or still. Keep those facts and omit the optional anchor.
func (v packValidator) dropPassageSceneRefs(ep *companion.Episode) bool {
	changed := false
	for i, scene := range ep.Body.Scenes {
		source := v.sources[scene.SceneRef]
		if source.Scene == "" && source.Block != "" && source.Chapter == v.chapter && v.editions[source.Edition] {
			ep.Body.Scenes[i].SceneRef = ""
			changed = true
		}
	}
	return changed
}

func (v packValidator) validateEpisode(ep companion.Episode, previous map[string]bool) error {
	seen := map[string]bool{}
	for _, tag := range ep.SearchTags {
		normalized := strings.ToLower(strings.Join(strings.Fields(tag), " "))
		if normalized == "" || seen[normalized] {
			return fmt.Errorf("blank or duplicate search tag %q", tag)
		}
		seen[normalized] = true
	}
	for _, f := range ep.Body.Chain {
		if err := v.item(f.ID, f.SourceRefs); err != nil {
			return err
		}
	}
	for _, f := range ep.Body.Scenes {
		if err := v.item(f.ID, f.SourceRefs); err != nil {
			return err
		}
		if f.SceneRef != "" {
			scene := v.sources[f.SceneRef]
			if scene.Chapter != v.chapter || scene.Scene == "" || !v.editions[scene.Edition] {
				return fmt.Errorf("invalid scene_ref %q", f.SceneRef)
			}
		}
		if f.Quote != "" && !slices.ContainsFunc(f.SourceRefs, func(ref string) bool { return strings.Contains(v.sources[ref].Text, f.Quote) }) {
			return fmt.Errorf("scene %q quotes text absent from its sources", f.ID)
		}
	}
	for _, f := range ep.Body.Clues {
		if err := v.item(f.ID, f.SourceRefs); err != nil {
			return err
		}
	}
	if err := v.facts(ep.Body.Contrasts); err != nil {
		return err
	}
	return v.topics(ep.Body.Topics, previous)
}

func validateSchema(schema *jsonschema.Schema, raw []byte, out any) error {
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return err
	}
	if err = schema.Validate(doc); err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}
