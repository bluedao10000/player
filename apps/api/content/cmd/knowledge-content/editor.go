package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content/internal/service/aiprovider"
	"folio.local/apps/api/content/internal/service/knowledge"
	"github.com/jackc/pgx/v5/pgxpool"
)

const editorUsage = `usage: knowledge-content COMMAND
  publish WORK | withdraw WORK
  changes [--after ID] [--since RFC3339] [--work SLUG] [--source SOURCE] [--external-work-id ID] [--limit N]
  work-bind WORK SOURCE EXTERNAL_ID [TITLE]
  drafts [WORK]
  draft-save WORK CHAPTER BASE FILE     (BASE=0 creates a draft; FILE=- reads stdin)
  draft-show WORK CHAPTER
  voice-samples WORK CHAPTER CHARACTER FILE  (FILE=- reads stdin)
  preview WORK CHAPTER [SCENE]          (with SCENE, stdin accepts preview turns in JSON)
  episode-publish WORK CHAPTER DRAFT
  episode-correct WORK CHAPTER BASE DRAFT
  episode-withdraw WORK CHAPTER BASE
  history WORK [CHAPTER]
  release-show WORK CHAPTER REVISION`

func edit(ctx context.Context, db *pgxpool.Pool, args []string, in io.Reader, out io.Writer) error {
	var result any
	var err error
	switch command := args[0]; command {
	case "publish", "withdraw":
		if len(args) != 2 {
			return errors.New(editorUsage)
		}
		revision, err := knowledge.ReleaseContent(ctx, db, args[1], command == "withdraw")
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s %s revision=%d\n", command, args[1], revision)
		return err
	case "changes":
		result, err = editorialChanges(ctx, db, args[1:])
	case "work-bind":
		if len(args) != 4 && len(args) != 5 {
			return errors.New(editorUsage)
		}
		var title string
		if len(args) == 5 {
			title = args[4]
		}
		result, err = knowledge.BindEditorialWork(ctx, db, args[1], args[2], args[3], title)
	case "drafts", "history":
		result, err = editorialList(ctx, db, args)
	case "draft-show":
		if len(args) != 3 {
			return errors.New(editorUsage)
		}
		result, err = knowledge.ReadEpisodeDraft(ctx, db, args[1], args[2])
	case "draft-save":
		if len(args) != 5 {
			return errors.New(editorUsage)
		}
		var base int64
		base, err = parseRevision(args[3], true)
		if err != nil {
			return err
		}
		result, err = saveDraft(ctx, db, args[1], args[2], base, args[4], in)
	case "preview":
		if len(args) != 3 && len(args) != 4 {
			return errors.New(editorUsage)
		}
		result, err = previewEpisode(ctx, db, args, in)
	case "episode-publish", "episode-correct", "episode-withdraw", "release-show":
		result, err = editRelease(ctx, db, args)
	default:
		return errors.New(editorUsage)
	}
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(out)
	encoder.SetIndent("", "  ")
	return encoder.Encode(result)
}

func editRelease(ctx context.Context, db *pgxpool.Pool, args []string) (knowledge.EpisodeRelease, error) {
	command := args[0]
	want := 4
	if command == "episode-correct" {
		want = 5
	}
	if len(args) != want {
		return knowledge.EpisodeRelease{}, errors.New(editorUsage)
	}
	work, chapter := args[1], args[2]
	revision, err := parseRevision(args[3], false)
	if err != nil {
		return knowledge.EpisodeRelease{}, err
	}
	switch command {
	case "release-show":
		return knowledge.ReadEpisodeRelease(ctx, db, work, chapter, revision)
	case "episode-publish":
		return knowledge.ReleaseEpisode(ctx, db, work, chapter, 0, revision)
	case "episode-correct":
		draft, err := parseRevision(args[4], false)
		if err != nil {
			return knowledge.EpisodeRelease{}, err
		}
		return knowledge.ReleaseEpisode(ctx, db, work, chapter, revision, draft)
	default:
		return knowledge.ReleaseEpisode(ctx, db, work, chapter, revision, 0)
	}
}

func parseRevision(raw string, allowZero bool) (int64, error) {
	revision, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || revision < 0 || revision == 0 && !allowZero {
		return 0, fmt.Errorf("invalid revision %q", raw)
	}
	return revision, nil
}

func saveDraft(ctx context.Context, db *pgxpool.Pool, work, chapter string, base int64, path string, in io.Reader) (knowledge.EpisodeDraft, error) {
	if path != "-" {
		file, err := os.Open(path)
		if err != nil {
			return knowledge.EpisodeDraft{}, err
		}
		defer file.Close()
		in = file
	}
	var body knowledge.EpisodeDraftBody
	if err := decodeEditorJSON(in, &body); err != nil {
		return knowledge.EpisodeDraft{}, err
	}
	return knowledge.SaveEpisodeDraft(ctx, db, work, chapter, base, body)
}

type previewSession struct {
	Work          string         `json:"work"`
	Chapter       string         `json:"chapter"`
	DraftRevision int64          `json:"draftRevision"`
	Scene         string         `json:"scene"`
	State         roleplay.State `json:"state"`
}

type previewInput struct {
	Session *previewSession  `json:"session,omitempty"`
	Turns   []roleplay.Input `json:"turns"`
	Locale  string           `json:"locale,omitempty"`
}

type previewResult struct {
	DraftRevision int64                     `json:"draftRevision"`
	Href          string                    `json:"href"`
	Publication   roleplay.Publication      `json:"publication"`
	Reading       *knowledge.EpisodeReading `json:"reading,omitempty"`
	Entry         *roleplay.Entry           `json:"entry,omitempty"`
	Opening       string                    `json:"opening,omitempty"`
	Evidence      []roleplay.Evidence       `json:"evidence,omitempty"`
	Predictions   []roleplay.Prediction     `json:"predictions,omitempty"`
	Session       *previewSession           `json:"session,omitempty"`
}

func previewEpisode(ctx context.Context, db *pgxpool.Pool, args []string, in io.Reader) (previewResult, error) {
	draft, publication, href, err := knowledge.PreviewEpisode(ctx, db, args[1], args[2])
	result := previewResult{DraftRevision: draft.Revision, Href: href, Publication: publication, Reading: draft.Body.Reading}
	if err != nil || len(args) == 3 {
		return result, err
	}
	scene, ok := publication.Scene(args[3])
	if !ok {
		return result, fmt.Errorf("scene %q not found in draft", args[3])
	}
	entry := scene.Entry()
	result.Entry = &entry
	result.Opening = scene.Opening
	result.Evidence = roleplay.PublicEvidence(scene.Evidence, draft.Chapter)
	result.Predictions = scene.Predictions

	body, err := readEditorJSON(in)
	if err != nil {
		return result, err
	}
	var input previewInput
	switch trimmed := bytes.TrimSpace(body); {
	case len(trimmed) == 0:
	case trimmed[0] == '[':
		err = decodeEditorJSON(bytes.NewReader(trimmed), &input.Turns)
	default:
		err = decodeEditorJSON(bytes.NewReader(trimmed), &input)
	}
	if err != nil {
		return result, err
	}
	session := previewSession{Work: draft.Work, Chapter: draft.Chapter, DraftRevision: draft.Revision, Scene: scene.ID}
	if earlier := input.Session; earlier != nil {
		if earlier.Work != session.Work || earlier.Chapter != session.Chapter ||
			earlier.DraftRevision != session.DraftRevision || earlier.Scene != session.Scene {
			return result, errors.New("preview session belongs to a different draft revision or scene")
		}
		session.State = earlier.State
	}

	for i, turn := range input.Turns {
		if turn.ID == "" {
			turn.ID = strconv.Itoa(len(session.State.Turns) + 1)
		}
		session.State, err = roleplay.Turn(ctx, roleplay.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
			return previewModel(ctx, db, instructions, prompt)
		}), scene, session.State, turn, input.Locale)
		if err != nil {
			return result, fmt.Errorf("preview turn %d: %w", i+1, err)
		}
	}
	result.Session = &session
	return result, nil
}

func previewModel(ctx context.Context, db *pgxpool.Pool, instructions, prompt string) (string, error) {
	provider, err := aiprovider.PreviewClient(db)
	if err != nil {
		if errors.Is(err, aiprovider.ErrStreamNotConfigured) {
			return "", errors.New("set EDITOR_ROLEPLAY_MODEL_BASE_URL and EDITOR_ROLEPLAY_MODEL_MODEL to generate a preview")
		}
		return "", err
	}
	var answer strings.Builder
	err = provider.Stream(ctx, instructions, prompt, func(delta string) error {
		_, err := answer.WriteString(delta)
		return err
	})
	return answer.String(), err
}

func readEditorJSON(in io.Reader) ([]byte, error) {
	const maxSize = 1 << 20
	body, err := io.ReadAll(io.LimitReader(in, maxSize+1))
	if err == nil && len(body) > maxSize {
		err = errors.New("editor JSON exceeds 1 MiB")
	}
	return body, err
}

func decodeEditorJSON(in io.Reader, target any) error {
	body, err := readEditorJSON(in)
	if err != nil {
		return err
	}
	if trimmed := bytes.TrimSpace(body); len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return errors.New("expected an editor JSON document")
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(target); err != nil {
		return err
	}
	if err := dec.Decode(new(json.RawMessage)); err != io.EOF {
		return errors.New("expected one editor JSON document")
	}
	return nil
}
