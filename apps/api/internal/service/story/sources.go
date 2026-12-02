package story

import (
	"context"
	"fmt"
	"slices"
	"strings"

	exploration "anime-agent/api/internal/repository/queries/exploration"
	q "anime-agent/api/internal/repository/queries/story"
	"github.com/jackc/pgx/v5"
)

type Source struct {
	Ref
	Work    string `json:"work"`
	Version int64  `json:"version"`
	Text    string `json:"text"`
	Source  string `json:"source"`
	Href    string `json:"href"`
}

// Sources returns whole-chapter evidence for the trusted production CLI.
// Reader calls additionally require their fixed scene, anchor and knowledge snapshot.
func Sources(ctx context.Context, tx pgx.Tx, work, chapter string) ([]Source, error) {
	if chapter == "" {
		return nil, fmt.Errorf("chapter is required")
	}
	var version int64
	var resolved string
	if err := tx.QueryRow(ctx, exploration.Scope, work, chapter, "").Scan(&version, &resolved); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, exploration.Knowledge, work, version, resolved, "", "search_evidence", "", false)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	prefix := fmt.Sprintf("%s/%d/%s/", work, version, chapter)
	sources := []Source{}
	for rows.Next() {
		var s Source
		var id, kind, title, aliases string
		var position int64
		if err := rows.Scan(&id, &kind, &title, &s.Text, &s.Href, &s.Source, &aliases, &position); err != nil {
			return nil, err
		}
		key, ok := strings.CutPrefix(id, prefix)
		if kind != "evidence" || !ok || !strings.HasPrefix(key, "evidence/") {
			continue
		}
		s.Ref = Ref{chapter, key, Digest(s.Text, s.Source)}
		s.Work = work
		s.Version = version
		sources = append(sources, s)
	}
	return sources, rows.Err()
}

func validateEdition(ctx context.Context, tx pgx.Tx, a Assertion) error {
	var version int64
	if err := tx.QueryRow(ctx, q.SQL["Active"], a.Work, a.Version).Scan(&version); err != nil {
		return fmt.Errorf("inactive or mismatched edition: %w", err)
	}
	for _, l := range a.Links {
		target, err := PublishedByID(ctx, tx, a.Version, l.ID, "")
		if err != nil {
			return fmt.Errorf("unavailable link %s/%d: %w", l.Key, l.ID, err)
		}
		if target.Key != l.Key || (target.Domain != "event" && target.Domain != "narrative") {
			return fmt.Errorf("link %q must point to its published event or narrative revision", l.Key)
		}
	}
	people := map[string]bool{}
	if a.Domain == "character" || a.Domain == "relationship" {
		people[a.Subject] = true
	}
	if a.Domain == "relationship" {
		people[a.Object] = true
	}
	for person := range a.Awareness {
		people[person] = true
	}
	for person := range people {
		var ok bool
		if err := tx.QueryRow(ctx, q.SQL["HasCharacter"], a.Version, person).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return fmt.Errorf("character %q absent from edition", person)
		}
	}
	needed := map[string]map[Ref]bool{}
	add := func(r Ref) {
		if needed[r.Chapter] == nil {
			needed[r.Chapter] = map[Ref]bool{}
		}
		needed[r.Chapter][r] = true
	}
	for _, r := range a.Evidence {
		add(r)
	}
	if a.Domain == "style" {
		var chapters []string
		for chapter := range needed {
			chapters = append(chapters, chapter)
		}
		switch {
		case a.Subject == a.Work || a.Subject == "work":
			if len(chapters) < 2 {
				return fmt.Errorf("work-level style requires representative evidence in multiple chapters")
			}
		case slices.Contains(chapters, a.Subject):
			// A chapter-level observation is identified by that chapter's slug.
		default:
			var known bool
			query := q.SQL["HasStyleScene"]
			args := []any{a.Version, a.Subject, chapters}
			if a.Predicate == "speech" || strings.HasPrefix(a.Predicate, "speech.") {
				query = q.SQL["HasCharacter"]
				args = args[:2]
			}
			if err := tx.QueryRow(ctx, query, args...).Scan(&known); err != nil {
				return err
			}
			if !known {
				return fmt.Errorf("unresolved style subject %q", a.Subject)
			}
		}
	}
	add(a.Reveal)
	for _, r := range a.Awareness {
		add(r)
	}
	for chapter, refs := range needed {
		sources, err := Sources(ctx, tx, a.Work, chapter)
		if err != nil {
			return err
		}
		for _, s := range sources {
			if s.Version == a.Version {
				delete(refs, s.Ref)
			}
		}
		if len(refs) > 0 {
			return fmt.Errorf("edition %d chapter %s has missing or changed source material", a.Version, chapter)
		}
	}
	return nil
}
