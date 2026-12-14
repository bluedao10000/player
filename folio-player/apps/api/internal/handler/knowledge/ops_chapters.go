package knowledge

import (
	"anime-agent/api/internal/config"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

// Local editions retain their artwork, chapters and ordering. Only merge new
// editorial guide chapters from the independently published Ops snapshot.
func opsRead(ctx context.Context, path string) []byte {
	origin := config.OpsChapterOrigin()
	if origin == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin.String()+"/api/v1/knowledge/"+path, nil)
	if err != nil {
		return nil
	}
	r, err := latestHTTP.Do(req)
	if err != nil {
		return nil
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return nil
	}
	const limit = 8 << 20
	b, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || len(b) > limit || !json.Valid(b) {
		return nil
	}
	return b
}

type jsonFields map[string]json.RawMessage
type chapterKey struct {
	Slug         string
	Episode      int
	Title, Intro string
	Href         string
}

func extendWork(local, remote jsonFields, work string) bool {
	var chapters, more []json.RawMessage
	if !latestSlug.MatchString(work) || json.Unmarshal(local["chapters"], &chapters) != nil || json.Unmarshal(remote["chapters"], &more) != nil {
		return false
	}
	seen := map[int]bool{}
	slugs := map[string]bool{}
	for _, raw := range chapters {
		var k chapterKey
		if json.Unmarshal(raw, &k) != nil {
			return false
		}
		seen[k.Episode] = true
		slugs[k.Slug] = true
	}
	// Work detail clients (including iOS) read storylines, discovery reads chapters.
	var stories []json.RawMessage
	withStories := json.Unmarshal(local["storylines"], &stories) == nil
	n := len(chapters)
	for _, raw := range more {
		var k chapterKey
		if json.Unmarshal(raw, &k) != nil || k.Episode <= 0 || seen[k.Episode] || slugs[k.Slug] || k.Slug != fmt.Sprintf("episode-%d", k.Episode) || k.Href != "/work/"+work+"/chapter/"+k.Slug {
			continue
		}
		chapters = append(chapters, raw)
		if withStories {
			story, _ := json.Marshal(map[string]any{
				"kind": "editorial_guide", "slug": k.Slug, "title": k.Title,
				"intro": k.Intro, "chapters": []json.RawMessage{raw},
			})
			stories = append(stories, story)
		}
		seen[k.Episode] = true
		slugs[k.Slug] = true
	}
	if len(chapters) == n {
		return false
	}
	if withStories {
		local["storylines"], _ = json.Marshal(stories)
	}
	local["chapters"], _ = json.Marshal(chapters)
	return true
}

func mergeOps(local, remote []byte, work string) []byte {
	if len(remote) == 0 {
		return local
	}
	var a, b jsonFields
	if json.Unmarshal(local, &a) != nil || json.Unmarshal(remote, &b) != nil {
		return local
	}
	if work != "" {
		if !extendWork(a, b, work) {
			return local
		}
	} else {
		var items, more []jsonFields
		if json.Unmarshal(a["items"], &items) != nil || json.Unmarshal(b["items"], &more) != nil {
			return local
		}
		bySlug := map[string]jsonFields{}
		for _, entry := range more {
			bySlug[string(entry["slug"])] = entry
		}
		for _, entry := range items {
			var slug string
			if json.Unmarshal(entry["slug"], &slug) == nil {
				extendWork(entry, bySlug[string(entry["slug"])], slug)
			}
		}
		a["items"], _ = json.Marshal(items)
	}
	out, err := json.Marshal(a)
	if err != nil {
		return local
	}
	return out
}
