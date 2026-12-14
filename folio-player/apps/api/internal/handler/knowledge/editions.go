package knowledge

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type edition struct {
	Alternative string          `json:"alternative"`
	Title       string          `json:"title"`
	Intro       string          `json:"intro"`
	Image       string          `json:"image"`
	Guide       json.RawMessage `json:"guide"`
}

var manifest struct {
	sync.Mutex
	changed time.Time
	data    map[string]edition
}
var imageKey = regexp.MustCompile("^/i/[a-f0-9]{64}$")
var unsafeEditionQuestion = regexp.MustCompile(`(?i)https?:|www\.|[<>\r\n\v\f\x{85}\x{2028}\x{2029}]`)

func (e edition) question() string {
	var guide struct {
		Questions []json.RawMessage `json:"questions"`
	}
	if json.Unmarshal(e.Guide, &guide) != nil {
		return ""
	}
	for i := len(guide.Questions) - 1; i >= 0; i-- {
		var question string
		if json.Unmarshal(guide.Questions[i], &question) != nil || unsafeEditionQuestion.MatchString(question) {
			continue
		}
		question = strings.TrimSpace(question)
		if (strings.HasSuffix(question, "？") || strings.HasSuffix(question, "?")) && utf8.RuneCountInString(question) <= 90 {
			return question
		}
	}
	return ""
}

func editions() map[string]edition {
	path := os.Getenv("OPS_EDITION_MANIFEST")
	if path == "" {
		return nil
	}
	manifest.Lock()
	defer manifest.Unlock()
	st, err := os.Stat(path)
	if err != nil || st.Size() > 32<<20 {
		return nil
	}
	if !manifest.changed.Equal(st.ModTime()) {
		raw, err := os.ReadFile(path)
		var next map[string]edition
		if err != nil || json.Unmarshal(raw, &next) != nil {
			return manifest.data
		}
		for k, v := range next {
			if !imageKey.MatchString(v.Image) || v.Title == "" || v.Intro == "" || len(v.Guide) == 0 {
				delete(next, k)
			}
		}
		manifest.data = next
		manifest.changed = st.ModTime()
	}
	return manifest.data
}

// Only decorate visible chapters. A snapshot must never resurrect a withdrawn episode.
func withEditions(body []byte, work string, detail bool) []byte {
	book := editions()
	if len(book) == 0 {
		return body
	}
	var doc map[string]any
	if json.Unmarshal(body, &doc) != nil || doc == nil {
		return body
	}
	decorate := func(raw any, w string, full bool) {
		card, _ := raw.(map[string]any)
		slug, _ := card["slug"].(string)
		if e, ok := book[w+"/"+slug]; ok && card["href"] == "/work/"+w+"/chapter/"+slug {
			card["title"], card["intro"], card["image"] = e.Title, e.Intro, e.Image
			card["edition_hook"] = e.Intro
			if question := e.question(); question != "" {
				card["edition_question"] = question
			}
			if e.Alternative != "" {
				card["edition_variant"] = e.Alternative
			}
			if full {
				doc["guide"] = e.Guide
			}
		}
	}
	if detail {
		decorate(doc["chapter"], work, true)
		decorate(doc["next_chapter"], work, false)
	} else {
		items := []any{doc}
		if work == "" {
			items, _ = doc["items"].([]any)
		}
		for _, raw := range items {
			item, _ := raw.(map[string]any)
			w := work
			if w == "" {
				w, _ = item["slug"].(string)
			}
			lines, _ := item["storylines"].([]any)
			for _, l := range append(lines, item) {
				line, _ := l.(map[string]any)
				cards, _ := line["chapters"].([]any)
				for _, ch := range cards {
					decorate(ch, w, false)
				}
			}
		}
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return body
	}
	return out
}
