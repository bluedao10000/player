package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"folio.local/apps/api/content/internal/netroute"
	q "folio.local/apps/api/content/internal/repository/queries/companion"
	"folio.local/apps/api/content/internal/service/companion"
	"github.com/jackc/pgx/v5"
)

type packWork struct {
	Slug    string  `json:"work"`
	Version int64   `json:"version"`
	Title   string  `json:"title"`
	Edition string  `json:"edition"`
	Origin  string  `json:"origin"`
	Season  *string `json:"season,omitempty"`
	Year    *int    `json:"year,omitempty"`
}
type sourceLink struct {
	Provider string `json:"provider"`
	Edition  string `json:"edition"`
	URL      string `json:"url"`
}
type packMaterial struct {
	Work         packWork                    `json:"work"`
	Members      []companion.Member          `json:"members"`
	ChapterIndex []chapterSummary            `json:"chapter_index"`
	Sources      map[string]companion.Source `json:"sources"`
	Predecessors map[string]bool             `json:"predecessors"`
	Gaps         []string                    `json:"source_gaps,omitempty"`
	Links        []sourceLink                `json:"links,omitempty"`
	Digest       string                      `json:"-"`
}
type chapterSummary struct {
	Chapter string `json:"chapter"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
}

func fingerprint(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}
func (m *packMaterial) add(s companion.Source) {
	s.Text = strings.TrimSpace(s.Text)
	if s.Text == "" {
		return
	}
	s.Digest = fingerprint(s.Text)
	ref := "s" + fingerprint(struct{ Edition, Chapter, Scene, Block, Person, URL, Digest string }{s.Edition, s.Chapter, s.Scene, s.Block, s.Person, s.URL, s.Digest})[:20]
	m.Sources[ref] = s
}
func (m packMaterial) editionID() string { return fmt.Sprintf("%s@%d", m.Work.Slug, m.Work.Version) }
func (m packMaterial) validator(chapter string) packValidator {
	editions := map[string]bool{m.editionID(): true}
	if chapter == "" {
		for prior := range m.Predecessors {
			editions[prior] = true
		}
	}
	return packValidator{sources: m.Sources, items: map[string]bool{}, editions: editions, chapter: chapter}
}
func clipPackText(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}
func readPackMaterial(ctx context.Context, tx pgx.Tx, w packWork) (packMaterial, error) {
	m := packMaterial{Work: w, Sources: map[string]companion.Source{}, Predecessors: map[string]bool{}}
	var name, edition, intro string
	var people []struct{ Slug, Name, Role, Portrait, Href string }
	var related []struct {
		ID                           string `json:"edition_id"`
		Title, Season, Synopsis, URL string
	}
	if err := tx.QueryRow(ctx, q.WorldSources, w.Slug, w.Version).Scan(&name, &edition, &intro, &people, &m.Links, &related); err != nil {
		return m, err
	}
	var err error
	m.Members, err = companion.Members(ctx, tx, w.Version)
	if err != nil {
		return m, err
	}
	m.add(companion.Source{Edition: m.editionID(), URL: "/work/" + w.Slug, Text: name + "（" + edition + "）\n" + intro})
	for _, p := range people {
		m.add(companion.Source{Edition: m.editionID(), Person: p.Slug, URL: p.Href, Text: p.Name + " " + p.Role})
	}
	slugs := make([]string, 0, len(m.Members))
	for _, member := range m.Members {
		slugs = append(slugs, member.Chapter)
		var card struct{ Intro, Title string }
		_ = json.Unmarshal(member.Card, &card)
		m.ChapterIndex = append(m.ChapterIndex, chapterSummary{member.Chapter, member.Title, card.Intro})
		m.add(companion.Source{Edition: m.editionID(), Chapter: member.Chapter, URL: "/work/" + w.Slug + "/chapter/" + member.Chapter, Text: member.Title + "\n" + card.Intro})
	}
	chapters, err := companion.Chapters(ctx, tx, w.Slug, w.Version, slugs)
	if err != nil {
		return m, err
	}
	for _, chapter := range chapters {
		for _, p := range chapter.Passages() {
			m.add(companion.Source{Edition: m.editionID(), Chapter: chapter.Slug, Block: p.Key, Text: p.Text})
		}
		scenes := chapter.SceneMaterial
		if len(scenes) == 0 {
			scenes = chapter.Scenes
		}
		for _, raw := range scenes {
			var s struct{ Slug, Title, Name, Label, Text, Place, Intro string }
			if err = json.Unmarshal(raw, &s); err != nil {
				return m, err
			}
			if s.Slug != "" {
				m.add(companion.Source{Edition: m.editionID(), Chapter: chapter.Slug, Scene: s.Slug, Text: strings.Join([]string{s.Title, s.Name, s.Label, s.Place, s.Text, s.Intro}, "\n")})
			}
		}
	}
	rows, err := tx.Query(ctx, q.Captures, w.Slug, w.Version)
	if err != nil {
		return m, err
	}
	for rows.Next() {
		var number int
		var slug string
		var timeAt time.Time
		var docs []struct {
			ID, Title, URL, Locator, Text, Excerpt string
			Sentences                              []string
		}
		if err = rows.Scan(&number, &slug, &docs, &timeAt); err != nil {
			rows.Close()
			return m, err
		}
		for _, d := range docs {
			m.add(companion.Source{Edition: m.editionID(), Chapter: slug, URL: d.URL, RetrievedAt: timeAt.UTC().Format(time.RFC3339), Text: clipPackText(strings.Join([]string{d.Title, d.Locator, d.Text, d.Excerpt, strings.Join(d.Sentences, "\n")}, "\n"), 1800)})
		}
	}
	if err = rows.Err(); err != nil {
		return m, err
	}
	rows.Close()
	evidence, err := tx.Query(ctx, q.PublishedEvidence, w.Version)
	if err != nil {
		return m, err
	}
	for evidence.Next() {
		var uri, locator, chapter string
		if err = evidence.Scan(&uri, &locator, &chapter); err != nil {
			evidence.Close()
			return m, err
		}
		m.add(companion.Source{Edition: m.editionID(), Chapter: chapter, URL: uri, Text: locator})
	}
	if err = evidence.Err(); err != nil {
		return m, err
	}
	for _, r := range related {
		// Links alone have no relation type. Retain locally published material as
		// candidates keyed by the source URL, pending an explicit prequel edge.
		if r.URL == "" {
			continue
		}
		prior := packRelated{ID: r.ID, URL: r.URL, Text: r.Title + " " + r.Season + "\n" + r.Synopsis}
		rows, err = tx.Query(ctx, q.RelatedEditionMaterial, r.ID)
		if err != nil {
			return m, err
		}
		for rows.Next() {
			var slug, title, edition, intro string
			var v int64
			var chapters []struct {
				Chapter, Title string
				Page           companion.Chapter
			}
			if err = rows.Scan(&slug, &v, &title, &edition, &intro, &chapters); err != nil {
				rows.Close()
				return m, err
			}
			prior.Text += "\n" + title + " " + edition + "\n" + intro
			for _, ch := range chapters {
				for _, p := range ch.Page.Passages() {
					prior.Text += "\n" + clipPackText(p.Text, 420)
				}
			}
		}
		if err = rows.Err(); err != nil {
			return m, err
		}
		rows.Close()
		m.add(companion.Source{Edition: "candidate:" + prior.ID, URL: prior.URL, Text: clipPackText(prior.Text, 5200)})
	}
	m.Digest = fingerprint(m)
	return m, nil
}

type packRelated struct{ ID, URL, Text string }

type publicPackSources struct{ client *http.Client }

func (s publicPackSources) fetch(ctx context.Context, endpoint string, out any) error {
	var last error
	for attempt := 0; attempt < 2; attempt++ {
		last = s.fetchOnce(ctx, endpoint, out)
		if last == nil || ctx.Err() != nil {
			return last
		}
	}
	return last
}
func (s publicPackSources) fetchOnce(ctx context.Context, endpoint string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Folio companion-packs/1 (public edition reference)")
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("public source returned HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(out)
}
func defaultPublicSources() publicPackSources {
	return publicPackSources{&http.Client{Transport: netroute.DefaultTransport(), Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

type bangumiSubject struct {
	Name          string
	Chinese       string `json:"name_cn"`
	Summary, Date string
	Type          int
	Info          []struct {
		Key   string
		Value json.RawMessage
	} `json:"infobox"`
}

func (s publicPackSources) addBangumi(ctx context.Context, m *packMaterial, id int) error {
	root := "https://api.bgm.tv/v0/subjects/" + strconv.Itoa(id)
	public := "https://bgm.tv/subject/" + strconv.Itoa(id)
	stamp := time.Now().UTC().Format(time.RFC3339)
	var subj bangumiSubject
	if err := s.fetch(ctx, root, &subj); err != nil {
		return err
	}
	if m.Work.Year != nil && len(subj.Date) >= 4 && !strings.HasPrefix(subj.Date, strconv.Itoa(*m.Work.Year)) {
		return fmt.Errorf("catalog date %s does not match release year %d", subj.Date, *m.Work.Year)
	}
	metadata, _ := json.Marshal(subj.Info)
	m.add(companion.Source{Edition: m.editionID(), URL: public, RetrievedAt: stamp, Text: clipPackText(subj.Name+" "+subj.Chinese+" "+subj.Date+"\n"+subj.Summary+"\n"+string(metadata), 4700)})
	var cast []struct {
		Name   string
		Actors []struct{ Name string }
	}
	if err := s.fetch(ctx, root+"/characters", &cast); err == nil {
		var lines []string
		for _, c := range cast {
			var names []string
			for _, a := range c.Actors {
				names = append(names, a.Name)
			}
			if len(names) > 0 {
				lines = append(lines, c.Name+" 配音 "+strings.Join(names, "、"))
			}
		}
		m.add(companion.Source{Edition: m.editionID(), URL: public + "/characters", RetrievedAt: stamp, Text: clipPackText(strings.Join(lines, "\n"), 3500)})
	} else {
		m.Gaps = append(m.Gaps, "Bangumi cast "+strconv.Itoa(id))
	}
	seen := map[int]bool{id: true}
	var visit func(int, int) error
	visit = func(id, depth int) error {
		if depth >= 4 {
			return nil
		}
		var relations []struct {
			ID, Type       int
			Name, Relation string
		}
		if err := s.fetch(ctx, "https://api.bgm.tv/v0/subjects/"+strconv.Itoa(id)+"/subjects", &relations); err != nil {
			return err
		}
		slices.SortFunc(relations, func(a, b struct {
			ID, Type       int
			Name, Relation string
		}) int {
			return a.ID - b.ID
		})
		for _, r := range relations {
			if seen[r.ID] || r.Type != subj.Type || !slices.Contains([]string{"前传", "前傳", "前作"}, r.Relation) {
				continue
			}
			seen[r.ID] = true
			var prior bangumiSubject
			idText := strconv.Itoa(r.ID)
			if err := s.fetch(ctx, "https://api.bgm.tv/v0/subjects/"+idText, &prior); err != nil {
				return fmt.Errorf("predecessor Bangumi %s: %w", idText, err)
			}
			if prior.Type != subj.Type || prior.Date != "" && subj.Date != "" && prior.Date >= subj.Date {
				continue
			}
			edition := "bangumi:" + idText
			m.Predecessors[edition] = true
			href := "https://bgm.tv/subject/" + idText
			m.add(companion.Source{Edition: edition, URL: href, RetrievedAt: stamp,
				Text: prior.Name + " " + prior.Chinese + " " + prior.Date + "\n" + prior.Summary})
			m.add(companion.Source{Edition: edition, URL: "https://bgm.tv/subject/" + strconv.Itoa(id), RetrievedAt: stamp,
				Text: r.Relation + " " + href + " " + r.Name})
			// Officially indexed episode descriptions give the offline model concrete
			// story changes even when the prior season has no local reader edition.
			var listing struct {
				Data []struct {
					Name        string
					Description string `json:"desc"`
				}
			}
			if e := s.fetch(ctx, "https://api.bgm.tv/v0/episodes?subject_id="+idText+"&type=0&limit=100", &listing); e == nil {
				for _, ep := range listing.Data {
					if strings.TrimSpace(ep.Description) == "" {
						continue
					}
					m.add(companion.Source{Edition: edition, URL: href + "/ep", RetrievedAt: stamp, Text: clipPackText(ep.Name+"\n"+ep.Description, 800)})
				}
			} else {
				m.Gaps = append(m.Gaps, "prior season episode summaries "+idText)
			}

			for ref, source := range m.Sources {
				if strings.HasPrefix(source.Edition, "candidate:") && bangumiID(source.URL) == r.ID {
					delete(m.Sources, ref)
					source.Edition = edition
					m.add(source)
				}
			}
			if err := visit(r.ID, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	return visit(id, 0)
}
func bangumiID(raw string) int {
	u, err := url.Parse(raw)
	if err != nil || !slices.Contains([]string{"bgm.tv", "bangumi.tv", "chii.in"}, u.Hostname()) {
		return 0
	}
	id, _ := strconv.Atoi(strings.TrimPrefix(strings.Trim(u.Path, "/"), "subject/"))
	return id
}
func (s publicPackSources) enrich(ctx context.Context, m *packMaterial) error {
	ids := map[int]bool{}
	for _, link := range m.Links {
		id := bangumiID(link.URL)
		if id == 0 && strings.EqualFold(link.Provider, "bangumi") {
			id, _ = strconv.Atoi(link.Edition)
		}
		if id > 0 && !ids[id] {
			ids[id] = true
			if err := s.addBangumi(ctx, m, id); err != nil {
				return fmt.Errorf("resolve Bangumi edition %d: %w", id, err)
			}
		}
		u, err := url.Parse(link.URL)
		if err != nil || u.Scheme != "https" || u.User != nil || !slices.Contains([]string{"zh.wikipedia.org", "en.wikipedia.org", "ja.wikipedia.org"}, u.Host) ||
			!strings.HasPrefix(u.EscapedPath(), "/wiki/") {
			continue
		}
		var doc struct{ Extract, Title string }
		if err = s.fetch(ctx, "https://"+u.Host+"/api/rest_v1/page/summary/"+strings.TrimPrefix(u.EscapedPath(), "/wiki/"), &doc); err != nil {
			m.Gaps = append(m.Gaps, "Wikipedia "+u.Host)
			continue
		}
		m.add(companion.Source{Edition: m.editionID(), URL: link.URL, RetrievedAt: time.Now().UTC().Format(time.RFC3339), Text: clipPackText(doc.Title+"\n"+doc.Extract, 3000)})
	}
	for id, s := range m.Sources {
		if strings.HasPrefix(s.Edition, "candidate:") {
			delete(m.Sources, id)
		}
	}
	if len(m.Links) == 0 && m.Work.Origin != "original" {
		m.Gaps = append(m.Gaps, "no verified external edition link")
	}
	return nil
}
