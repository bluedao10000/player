package suggestions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"folio.local/apps/agent/roleplay"
)

const (
	maxRoleplayPriorTurns  = 4
	maxRoleplayContextRune = 1800
)

// CharacterInputFromJSON builds a strictly public CharacterInput from the public
// character profile JSON served by /api/v1/knowledge/worlds/:work/characters/:slug.
func CharacterInputFromJSON(raw []byte) (CharacterInput, bool) {
	var page struct {
		Intro string `json:"intro"`
		Work  struct {
			Slug  string `json:"slug"`
			Title string `json:"title"`
		} `json:"work"`
		Character struct {
			Slug string `json:"slug"`
			Name string `json:"name"`
			Role string `json:"role"`
		} `json:"character"`
		Appearances   []CharacterAppearance   `json:"appearances"`
		ScenePreviews []CharacterScenePreview `json:"scene_previews"`
	}
	if err := json.Unmarshal(raw, &page); err != nil {
		return CharacterInput{}, false
	}
	if strings.TrimSpace(page.Work.Slug) == "" || strings.TrimSpace(page.Character.Slug) == "" || strings.TrimSpace(page.Character.Name) == "" {
		return CharacterInput{}, false
	}
	return CharacterInput{
		Market:        DefaultMarket,
		Locale:        DefaultLocale,
		WorkSlug:      strings.TrimSpace(page.Work.Slug),
		WorkTitle:     strings.TrimSpace(page.Work.Title),
		CharacterSlug: strings.TrimSpace(page.Character.Slug),
		CharacterName: strings.TrimSpace(page.Character.Name),
		Role:          strings.TrimSpace(page.Character.Role),
		Intro:         strings.TrimSpace(page.Intro),
		Appearances:   page.Appearances,
		ScenePreviews: page.ScenePreviews,
	}, true
}

// SceneOpenerInputFromScene extracts ONLY whitelisted public/visible scene fields.
// Private fields (Hesitation, Goal, inferred knowledge, Voice.Samples) are NEVER
// exposed in the model payload; they are placed solely in ForbiddenPrivateTexts
// for server-side post-validation leak detection.
func SceneOpenerInputFromScene(pub roleplay.Publication, scene roleplay.Scene, locale string) SceneOpenerInput {
	if strings.TrimSpace(locale) == "" {
		locale = DefaultLocale
	}
	habits := make([]string, 0, len(scene.InteractionHabits)+4)
	for _, h := range scene.InteractionHabits {
		if s := strings.TrimSpace(h); s != "" {
			habits = append(habits, s)
		}
	}
	var forbidden []string
	if h := strings.TrimSpace(scene.Hesitation); h != "" {
		forbidden = append(forbidden, h)
	}
	if g := strings.TrimSpace(scene.Goal); g != "" {
		forbidden = append(forbidden, g)
	}
	if scene.Voice != nil {
		for _, h := range scene.Voice.Habits {
			if s := strings.TrimSpace(h); s != "" {
				habits = append(habits, s)
			}
		}
		for _, sample := range scene.Voice.Samples {
			if s := strings.TrimSpace(sample.Text); s != "" {
				forbidden = append(forbidden, s)
			}
		}
	}
	var publicKnow []string
	for _, k := range scene.Knowledge {
		text := strings.TrimSpace(k.Text)
		if text == "" {
			continue
		}
		switch k.Kind {
		case "witnessed":
			publicKnow = append(publicKnow, text)
		case "heard":
			if src := strings.TrimSpace(k.Source); src != "" {
				publicKnow = append(publicKnow, fmt.Sprintf("听说（%s）：%s", src, text))
			} else {
				publicKnow = append(publicKnow, text)
			}
		default:
			// Unrevealed inferred knowledge is private; never pass to opener suggestions.
			forbidden = append(forbidden, text)
		}
	}
	return SceneOpenerInput{
		Market:                DefaultMarket,
		Locale:                locale,
		WorkSlug:              strings.TrimSpace(pub.Work),
		ChapterSlug:           strings.TrimSpace(pub.Chapter),
		Revision:              pub.Revision,
		SceneID:               strings.TrimSpace(scene.ID),
		CharacterSlug:         strings.TrimSpace(scene.Character),
		CharacterName:         strings.TrimSpace(scene.CharacterName),
		ReaderIdentity:        strings.TrimSpace(scene.ReaderIdentity),
		Label:                 strings.TrimSpace(scene.Label),
		Opening:               strings.TrimSpace(scene.Opening),
		Disposition:           strings.TrimSpace(scene.Disposition),
		Situation:             strings.TrimSpace(scene.Situation),
		InteractionHabits:     uniqueStrings(habits),
		PublicKnowledge:       uniqueStrings(publicKnow),
		ForbiddenPrivateTexts: uniqueStrings(forbidden),
	}
}

// RoleplayNextInputFromSession builds a strictly visible, bounded context from the
// latest completed turn and up to 2-4 recent accepted turns, plus explicit address/boundary lines.
// Never includes unsent drafts, unchosen suggestions, failed turns, replaced reroll replies,
// or private scene fields (Hesitation, Goal, inferred knowledge, Voice.Samples).
func RoleplayNextInputFromSession(pub roleplay.Publication, scene roleplay.Scene, turns []roleplay.Exchange, locale string) (RoleplayNextInput, bool) {
	opener := SceneOpenerInputFromScene(pub, scene, locale)
	accepted := make([]roleplay.Exchange, 0, len(turns))
	for _, t := range turns {
		if t.Mode == roleplay.Acting && t.Action == roleplay.Speak &&
			strings.TrimSpace(t.Text) != "" && strings.TrimSpace(t.Answer) != "" {
			accepted = append(accepted, t)
		}
	}
	if len(accepted) == 0 {
		return RoleplayNextInput{}, false
	}
	last := accepted[len(accepted)-1]
	out := RoleplayNextInput{
		Locale:                opener.Locale,
		CharacterName:         opener.CharacterName,
		ReaderIdentity:        opener.ReaderIdentity,
		Opening:               opener.Opening,
		Disposition:           opener.Disposition,
		Situation:             opener.Situation,
		InteractionHabits:     opener.InteractionHabits,
		ForbiddenPrivateTexts: opener.ForbiddenPrivateTexts,
		LastTurn: DialogueTurn{
			ReaderLine:      strings.TrimSpace(last.Text),
			CharacterAnswer: strings.TrimSpace(last.Answer),
			Mood:            string(last.Mood),
			Cue:             strings.TrimSpace(last.Cue),
		},
	}

	remaining := maxRoleplayContextRune - turnRunes(out.LastTurn)
	if remaining < 0 {
		remaining = 0
	}
	prior := make([]DialogueTurn, 0, maxRoleplayPriorTurns)
	var boundaries []string
	var address string
	for i := len(accepted) - 2; i >= 0; i-- {
		t := accepted[i]
		dt := DialogueTurn{
			ReaderLine:      strings.TrimSpace(t.Text),
			CharacterAnswer: strings.TrimSpace(t.Answer),
			Mood:            string(t.Mood),
			Cue:             strings.TrimSpace(t.Cue),
		}
		if address == "" && looksLikeAddressLine(dt.ReaderLine) {
			address = dt.ReaderLine
		}
		if looksLikeBoundaryLine(dt.ReaderLine) && len(boundaries) < 2 {
			boundaries = append(boundaries, dt.ReaderLine)
		}
		if len(prior) < maxRoleplayPriorTurns {
			cost := turnRunes(dt)
			if cost <= remaining {
				remaining -= cost
				prior = append(prior, dt)
			}
		}
	}
	slices.Reverse(prior)
	slices.Reverse(boundaries)
	out.PriorTurns = prior
	out.AddressRequest = address
	out.Boundaries = uniqueStrings(boundaries)
	return out, true
}

func turnRunes(t DialogueTurn) int {
	return utf8.RuneCountInString(t.ReaderLine) + utf8.RuneCountInString(t.CharacterAnswer) + utf8.RuneCountInString(t.Cue) + len(t.Mood)
}

func looksLikeAddressLine(text string) bool {
	s := strings.TrimSpace(text)
	if utf8.RuneCountInString(s) > 36 {
		return false
	}
	lower := strings.ToLower(s)
	return strings.Contains(s, "叫我") || strings.Contains(s, "称呼我") || strings.Contains(lower, "call me ")
}

func looksLikeBoundaryLine(text string) bool {
	s := strings.TrimSpace(text)
	if utf8.RuneCountInString(s) > 60 {
		return false
	}
	for _, kw := range []string{"别问", "不想提", "别提", "不要说教", "不用建议", "别碰", "别靠近", "不想聊这个"} {
		if strings.Contains(s, kw) {
			return true
		}
	}
	return false
}

// CharacterMaterials builds whitelisted public materials and checks whether enough
// character-specific substance exists to generate character_topics.
func CharacterMaterials(in CharacterInput) ([]Material, string) {
	if strings.TrimSpace(in.CharacterName) == "" || strings.TrimSpace(in.CharacterSlug) == "" {
		return nil, "missing_character_identity"
	}
	var materials []Material
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		materials = append(materials, Material{
			ID:   fmt.Sprintf("m%d", len(materials)+1),
			Kind: kind,
			Text: clipRunes(text, 480),
		})
	}
	hasSubstance := false
	if role := strings.TrimSpace(in.Role); role != "" {
		add("character_role", fmt.Sprintf("%s：%s", in.CharacterName, role))
		if utf8.RuneCountInString(role) >= 6 {
			hasSubstance = true
		}
	}
	if intro := strings.TrimSpace(in.Intro); intro != "" {
		add("character_intro", intro)
		if utf8.RuneCountInString(intro) >= 12 {
			hasSubstance = true
		}
	}
	for _, f := range in.PublicFacts {
		if s := strings.TrimSpace(f); s != "" {
			add("character_fact", s)
			hasSubstance = true
		}
	}
	for _, sc := range in.ScenePreviews {
		parts := nonEmpty(sc.Title, sc.Place)
		if len(parts) > 0 {
			add("scene_preview", strings.Join(parts, " · "))
			hasSubstance = true
		}
	}
	for _, ap := range in.Appearances {
		parts := nonEmpty(ap.Label, ap.Title, ap.Intro)
		if len(parts) > 0 {
			add("appearance", strings.Join(parts, "："))
			if strings.TrimSpace(ap.Intro) != "" {
				hasSubstance = true
			}
		}
	}
	if !hasSubstance || len(materials) == 0 {
		return nil, "missing_character_profile"
	}
	return materials, ""
}

// SceneOpenerMaterials builds strictly visible materials for scene_openers.
func SceneOpenerMaterials(in SceneOpenerInput) ([]Material, string) {
	if strings.TrimSpace(in.CharacterName) == "" {
		return nil, "missing_character_name"
	}
	if strings.TrimSpace(in.Opening) == "" {
		return nil, "missing_scene_opening"
	}
	var materials []Material
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		materials = append(materials, Material{
			ID:   fmt.Sprintf("m%d", len(materials)+1),
			Kind: kind,
			Text: clipRunes(text, 420),
		})
	}
	add("opening", in.Opening)
	if in.Situation != "" {
		add("situation", in.Situation)
	}
	if in.Disposition != "" {
		add("disposition", in.Disposition)
	}
	if in.ReaderIdentity != "" {
		add("reader_identity", in.ReaderIdentity)
	}
	for _, h := range in.InteractionHabits {
		add("tone_habit", h)
	}
	for _, k := range in.PublicKnowledge {
		add("visible_fact", k)
	}
	return materials, ""
}

// RoleplayNextMaterials builds strictly visible materials for roleplay_next.
func RoleplayNextMaterials(in RoleplayNextInput) ([]Material, string) {
	if strings.TrimSpace(in.CharacterName) == "" || strings.TrimSpace(in.LastTurn.CharacterAnswer) == "" {
		return nil, "missing_last_turn"
	}
	var materials []Material
	add := func(kind, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		materials = append(materials, Material{
			ID:   fmt.Sprintf("m%d", len(materials)+1),
			Kind: kind,
			Text: clipRunes(text, 480),
		})
	}
	if in.Opening != "" {
		add("opening", in.Opening)
	}
	if in.Situation != "" {
		add("situation", in.Situation)
	}
	if in.Disposition != "" {
		add("disposition", in.Disposition)
	}
	if in.ReaderIdentity != "" {
		add("reader_identity", in.ReaderIdentity)
	}
	for _, h := range in.InteractionHabits {
		add("tone_habit", h)
	}
	if in.AddressRequest != "" {
		add("address_request", in.AddressRequest)
	}
	for _, b := range in.Boundaries {
		add("boundary", b)
	}
	for _, p := range in.PriorTurns {
		add("prior_turn", formatTurn(in.CharacterName, p))
	}
	add("last_turn", formatTurn(in.CharacterName, in.LastTurn))
	return materials, ""
}

func formatTurn(character string, t DialogueTurn) string {
	var b strings.Builder
	b.WriteString("读者：")
	b.WriteString(strings.TrimSpace(t.ReaderLine))
	b.WriteString("\n")
	b.WriteString(character)
	if t.Mood != "" || t.Cue != "" {
		b.WriteString("（")
		if t.Mood != "" {
			b.WriteString(t.Mood)
		}
		if t.Mood != "" && t.Cue != "" {
			b.WriteString("；")
		}
		if t.Cue != "" {
			b.WriteString(t.Cue)
		}
		b.WriteString("）")
	}
	b.WriteString("：")
	b.WriteString(strings.TrimSpace(t.CharacterAnswer))
	return b.String()
}

func GenerateCharacterTopics(ctx context.Context, model Model, in CharacterInput) (Result, error) {
	materials, missing := CharacterMaterials(in)
	if missing != "" {
		return Result{Suggestions: []string{}, MissingReason: missing}, nil
	}
	if model == nil {
		return Result{Suggestions: []string{}}, errors.New("suggestions model unavailable")
	}
	payload := struct {
		Task      TaskKind   `json:"task"`
		Work      string     `json:"work"`
		Character string     `json:"character"`
		MaxItems  int        `json:"maxItems"`
		Materials []Material `json:"materials"`
	}{
		Task:      TaskCharacterTopics,
		Work:      in.WorkTitle,
		Character: in.CharacterName,
		MaxItems:  TaskCharacterTopics.MaxItems(),
		Materials: materials,
	}
	raw, err := callModel(ctx, model, taskInstructions(TaskCharacterTopics, in.normalizedLocale()), payload)
	if err != nil {
		return Result{Suggestions: []string{}}, err
	}
	return validateCandidates(raw, validationOptions{
		Kind:          TaskCharacterTopics,
		CharacterName: in.CharacterName,
		Materials:     materials,
	}), nil
}

func GenerateSceneOpeners(ctx context.Context, model Model, in SceneOpenerInput) (Result, error) {
	materials, missing := SceneOpenerMaterials(in)
	if missing != "" {
		return Result{Suggestions: []string{}, MissingReason: missing}, nil
	}
	if model == nil {
		return Result{Suggestions: []string{}}, errors.New("suggestions model unavailable")
	}
	identity := in.ReaderIdentity
	if identity == "" {
		identity = "读者本人（无预设关系或承诺）"
	}
	payload := struct {
		Task           TaskKind   `json:"task"`
		Character      string     `json:"character"`
		ReaderIdentity string     `json:"readerIdentity"`
		MaxItems       int        `json:"maxItems"`
		Materials      []Material `json:"materials"`
	}{
		Task:           TaskSceneOpeners,
		Character:      in.CharacterName,
		ReaderIdentity: identity,
		MaxItems:       TaskSceneOpeners.MaxItems(),
		Materials:      materials,
	}
	raw, err := callModel(ctx, model, taskInstructions(TaskSceneOpeners, in.normalizedLocale()), payload)
	if err != nil {
		return Result{Suggestions: []string{}}, err
	}
	return validateCandidates(raw, validationOptions{
		Kind:                  TaskSceneOpeners,
		CharacterName:         in.CharacterName,
		Materials:             materials,
		EchoTargets:           []string{in.Opening},
		ForbiddenPrivateTexts: in.ForbiddenPrivateTexts,
	}), nil
}

func GenerateRoleplayNext(ctx context.Context, model Model, in RoleplayNextInput) (Result, error) {
	if IsQuietRequest(in.LastTurn.ReaderLine, in.LastTurn.CharacterAnswer) {
		return Result{Suggestions: []string{}}, nil
	}
	materials, missing := RoleplayNextMaterials(in)
	if missing != "" {
		return Result{Suggestions: []string{}, MissingReason: missing}, nil
	}
	if model == nil {
		return Result{Suggestions: []string{}}, errors.New("suggestions model unavailable")
	}
	identity := in.ReaderIdentity
	if identity == "" {
		identity = "读者本人（无预设关系或承诺）"
	}
	payload := struct {
		Task           TaskKind   `json:"task"`
		Character      string     `json:"character"`
		ReaderIdentity string     `json:"readerIdentity"`
		MaxItems       int        `json:"maxItems"`
		Materials      []Material `json:"materials"`
	}{
		Task:           TaskRoleplayNext,
		Character:      in.CharacterName,
		ReaderIdentity: identity,
		MaxItems:       TaskRoleplayNext.MaxItems(),
		Materials:      materials,
	}
	raw, err := callModel(ctx, model, taskInstructions(TaskRoleplayNext, in.normalizedLocale()), payload)
	if err != nil {
		return Result{Suggestions: []string{}}, err
	}
	return validateCandidates(raw, validationOptions{
		Kind:                  TaskRoleplayNext,
		CharacterName:         in.CharacterName,
		Materials:             materials,
		EchoTargets:           []string{in.Opening, in.LastTurn.CharacterAnswer, in.LastTurn.ReaderLine},
		ForbiddenPrivateTexts: in.ForbiddenPrivateTexts,
	}), nil
}

func callModel(ctx context.Context, model Model, instructions string, payload any) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	raw, err := model.Generate(ctx, instructions, string(encoded))
	if canceled := ctx.Err(); canceled != nil {
		return "", canceled
	}
	return raw, err
}

func clipRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max])
}

func nonEmpty(parts ...string) []string {
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if s := strings.TrimSpace(p); s != "" {
			out = append(out, s)
		}
	}
	return out
}
