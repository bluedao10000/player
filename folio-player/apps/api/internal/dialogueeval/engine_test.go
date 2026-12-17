package dialogueeval

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"folio.local/agent/companion"
	"folio.local/agent/exploration"
	"folio.local/agent/roleplay"
)

const engineLocale = exploration.DefaultResponseLocale

func play(ctx context.Context, r request, model invoke) (session, trace, error) {
	return enginePlay(ctx, r, model, nil, false, &engineTools{ctx: ctx})
}

func playWithSceneReplay(ctx context.Context, r request, model invoke, replay *sceneReplay) (session, trace, error) {
	if replay == nil {
		return r.Prior, trace{}, errors.New("verified scene replay is unavailable")
	}
	return enginePlay(ctx, r, model, replay, false, &engineTools{ctx: ctx})
}

func enginePlay(ctx context.Context, r request, model invoke, replay *sceneReplay, consent bool, tools *engineTools) (session, trace, error) {
	if err := ctx.Err(); err != nil {
		return r.Prior, trace{}, err
	}
	var entry sceneReplayEntry
	if replay != nil {
		var err error
		entry, err = replay.entry(r.Anchor, r.Cut)
		if err != nil {
			return r.Prior, trace{}, err
		}
		r.Cut = entry.cut
	}
	switch r.Mode {
	case "roleplay":
		var details trace
		prior := r.Prior.Role
		prior.Turns = slices.Clone(prior.Turns)
		r.Question = strings.TrimSpace(r.Question)
		input := roleplay.Input{
			ID: fmt.Sprintf("turn-%d", len(prior.Turns)+1), Action: roleplay.Speak, Text: r.Question,
		}
		next, err := roleplay.Turn(ctx, roleplay.ModelFunc(engineInvoke(r, model, &details)), r.Cut.Scene, prior, input, engineLocale)
		return engineRoleResult(ctx, r.Prior, next, details, err)
	case "companion":
		var material exploration.Context
		var err error
		if replay == nil {
			material, err = engineCutContext(r)
		} else {
			material, err = replay.readContext(ctx, entry, r, consent)
		}
		if err != nil {
			return r.Prior, trace{}, err
		}
		return engineExecuteCompanion(ctx, r, material, model, tools)
	default:
		return r.Prior, trace{}, fmt.Errorf("unknown dialogue mode %q", r.Mode)
	}
}

func engineReroll(ctx context.Context, r request, model invoke, targetID, operationID string) (session, trace, error) {
	var details trace
	original := r.Prior
	prior := original.Role
	if prior.RerollTarget() == targetID && targetID != "" {
		last := len(prior.Turns) - 1
		r.Question = prior.Turns[last].Text
		r.Prior.Role.Turns = prior.Turns[:last]
	}
	next, err := roleplay.RerollReply(ctx, roleplay.ModelFunc(engineInvoke(r, model, &details)), r.Cut.Scene, prior, targetID, operationID)
	return engineRoleResult(ctx, original, next, details, err)
}

func engineRoleResult(ctx context.Context, prior session, next roleplay.State, details trace, err error) (session, trace, error) {
	if err != nil {
		return prior, details, err
	}
	if err := ctx.Err(); err != nil {
		return prior, details, err
	}
	prior.Role = next
	return prior, details, nil
}

func engineInvoke(r request, model invoke, details *trace) invoke {
	return func(ctx context.Context, system, input string) (string, error) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if model == nil {
			return "", errors.New("dialogue evaluation model unavailable")
		}
		system, input, draft, err := prepare(r, system, input)
		*details = draft
		if err != nil {
			return "", err
		}
		return model(ctx, system, input)
	}
}

// engineCutContext rebuilds the offline fixture as a single visible scene.
// Facts and the citation target share the same reviewed stop point.
func engineCutContext(r request) (exploration.Context, error) {
	scene := r.Cut.Scene
	chapter := scene.ID
	for _, anchor := range scene.Evidence {
		if anchor.URL == r.Cut.Source && anchor.Chapter != "" {
			chapter = anchor.Chapter
			break
		}
	}
	if chapter == "" {
		return exploration.Context{}, errors.New("dialogue cut has no scene")
	}
	anchor := scene.ID
	if _, fragment, ok := strings.Cut(r.Cut.Source, "#"); ok && fragment == "passage-"+scene.ID {
		anchor = fragment
	}
	position := exploration.Position{Kind: "scene", Chapter: chapter, Scene: scene.ID, Anchor: anchor}
	members := exploration.VisibleMembers([]companion.Member{{Chapter: chapter}}, position)
	material := exploration.Context{
		Title: scene.Label, Edition: "隔离评测场景", Position: position, History: r.Prior.History,
		Visibility: exploration.NewVisibility(members, nil, nil, position, r.Question, r.Prior.History, false),
	}
	if len(r.Cut.Facts) > 0 {
		href := exploration.SafeLink(r.Cut.Source)
		if href == "" {
			return exploration.Context{}, errors.New("dialogue cut facts require a safe source")
		}
		for i, fact := range r.Cut.Facts {
			id := fmt.Sprintf("%s/fact/%d", scene.ID, i+1)
			source := companion.Source{Edition: material.Edition, Chapter: chapter, Scene: scene.ID, Text: fact, URL: href}
			if !material.Visibility.Source(id, source) {
				return exploration.Context{}, errors.New("dialogue cut source is outside the visible scene")
			}
			ref := material.AddReference("", exploration.Card{
				ID: id, Kind: "evidence", Title: scene.Label, Text: fact, Href: href, Source: material.Edition,
			})
			material.Passages = append(material.Passages, ref)
		}
	}
	return material, nil
}

func engineVisibleHistory(material exploration.Context) []exploration.HistoryEntry {
	var visible []exploration.HistoryEntry
	for _, turn := range material.History {
		if strings.TrimSpace(turn.Question) != "" && strings.TrimSpace(turn.Answer) != "" &&
			!exploration.ExplicitReveal(turn.Question) && material.Visibility.Text(turn.Question) && material.Visibility.Text(turn.Answer) {
			visible = append(visible, turn)
		}
	}
	return visible
}

func playCompanion(ctx context.Context, r request, material exploration.Context, model invoke) (session, trace, error) {
	// The visibility probe uses a separate synthetic Player context.
	r.Cut = cut{}
	return engineExecuteCompanion(ctx, r, material, model, &engineTools{ctx: ctx})
}

func engineExecuteCompanion(ctx context.Context, r request, material exploration.Context, model invoke, tools *engineTools) (session, trace, error) {
	var details trace
	if err := ctx.Err(); err != nil {
		return r.Prior, details, err
	}
	material.History = engineVisibleHistory(material)
	material.AskedQuestions = slices.Clone(material.AskedQuestions)
	for _, turn := range material.History {
		material.AskedQuestions = append(material.AskedQuestions, turn.Question)
	}
	visible := r
	visible.Prior.History = material.History
	call := engineInvoke(visible, model, &details)
	stream := engineStreamFunc(func(ctx context.Context, system, input string, emit func(string) error) error {
		raw, err := call(ctx, system, input)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if raw != "" {
			if emitErr := emit(raw); emitErr != nil {
				return emitErr
			}
		}
		return err
	})
	orchestrator := exploration.Orchestrator{Model: stream, Locale: engineLocale}
	if _, err := orchestrator.Execute(ctx, r.Question, false, material, tools); err != nil {
		return r.Prior, details, err
	}
	if err := ctx.Err(); err != nil {
		return r.Prior, details, err
	}
	if !tools.published {
		return r.Prior, details, errors.New("dialogue companion turn has no final publication")
	}
	next := r.Prior
	next.History = append(slices.Clone(next.History), exploration.HistoryEntry{Question: r.Question, Answer: tools.answer})
	return next, details, nil
}

type engineStreamFunc func(context.Context, string, string, func(string) error) error

func (f engineStreamFunc) Stream(ctx context.Context, system, input string, emit func(string) error) error {
	return f(ctx, system, input, emit)
}

type engineTools struct {
	ctx       context.Context
	preview   func(string, int)
	onPublish func(string, []exploration.Card, exploration.CompanionUpdate) error
	published bool
	answer    string
}

func (t *engineTools) EmitPreview(delta string, offset int) {
	if t.preview != nil {
		t.preview(delta, offset)
	}
}

func (t *engineTools) BeginTool(string, string) (exploration.ToolReceipt, error) {
	return exploration.ToolReceipt{Status: "unavailable"}, nil
}

func (t *engineTools) EndTool(int64, []exploration.Card, string, string, *int) error {
	return errors.New("dialogue evaluation never dispatches search tools")
}

func (t *engineTools) Search(context.Context, string) ([]exploration.Card, error) {
	return nil, errors.New("dialogue evaluation never dispatches search tools")
}

func (t *engineTools) Publish(answer string, cards []exploration.Card, update exploration.CompanionUpdate) error {
	if err := t.ctx.Err(); err != nil {
		return err
	}
	if t.onPublish != nil {
		if err := t.onPublish(answer, cards, update); err != nil {
			return err
		}
	}
	if update.Final {
		t.published = true
		t.answer = answer
	}
	return nil
}
