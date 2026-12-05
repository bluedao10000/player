package exploration

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	q "anime-agent/api/internal/repository/queries/exploration"
	"github.com/jackc/pgx/v5"
)

// Episodes are release positions; they are never converted to story-world time.
var episodeMention = regexp.MustCompile(`(?i)第\s*([0-9零〇一二两三四五六七八九十百千]+)\s*[集话話]|\b(?:episode|ep\.?)\s*([0-9]+)\b`)
var previousChapter = regexp.MustCompile(`(?i)上(?:一)?[集话話章篇]|前一[集章篇]|previous (episode|chapter)|last (episode|chapter)`)
var beforeEpisode = regexp.MustCompile(`(?i)(集|[话話])(之|以)?前|before (episode|ep\.)`)
var unspecifiedPast = regexp.MustCompile(`(?i)更早|若干集前|几集前|幾集前|before (?:this|that) episode|episodes earlier`)

func episodeNumber(raw string) int {
	if n, err := strconv.Atoi(raw); err == nil {
		return n
	}
	digits := "〇一二三四五六七八九"
	sum, digit := 0, 0
	for _, r := range strings.NewReplacer("零", "〇", "两", "二").Replace(raw) {
		if i := strings.IndexRune(digits, r); i >= 0 {
			digit = utf8.RuneCountInString(digits[:i])
			continue
		}
		unit := map[rune]int{'十': 10, '百': 100, '千': 1000}[r]
		if unit == 0 {
			return 0
		}
		if digit == 0 {
			digit = 1
		}
		sum += digit * unit
		digit = 0
	}
	return sum + digit
}

// Bind a retrospective question to the chapter named by the reader. The
// model's optional storyAt can only narrow this independently resolved bound.
func knowledgeHorizon(ctx context.Context, tx pgx.Tx, version int64, currentChapter, question string, visible map[string]bool) (map[string]bool, bool, error) {
	mentions := episodeMention.FindAllStringSubmatch(question, -1)
	if len(mentions) == 0 && !previousChapter.MatchString(question) {
		return nil, unspecifiedPast.MatchString(question), nil
	}
	episode := 0
	for _, m := range mentions {
		n := episodeNumber(m[1] + m[2])
		if n <= 0 {
			return nil, true, nil
		}
		if episode == 0 || n < episode {
			episode = n
		}
	}
	var rows pgx.Rows
	var err error
	if len(mentions) == 0 {
		rows, err = tx.Query(ctx, q.PreviousChapter, version, currentChapter)
	} else {
		if beforeEpisode.MatchString(question) {
			episode--
		}
		rows, err = tx.Query(ctx, q.EpisodeChapter, version, episode)
	}
	if err != nil {
		return nil, true, err
	}
	chapters, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, true, err
	}
	if len(chapters) != 1 || !visible[chapters[0]] {
		return nil, true, nil
	}
	rows, err = tx.Query(ctx, q.ThroughChapter, version, chapters[0], false)
	if err != nil {
		return nil, true, err
	}
	chapters, err = pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, true, err
	}
	result := make(map[string]bool, len(chapters))
	for _, slug := range chapters {
		result[slug] = true
	}
	return result, true, nil
}

var roleVoice = regexp.MustCompile(`(?i)视角|角度|口吻|身份|扮演|眼中|亲眼|用.{0,12}(语气|说话)|假装|第一人称|in.character|perspective|role.?play|as if|first.person|point of view`)
var observedKnowledge = regexp.MustCompile(`(?i)(是否|已经|有没有|当时).{0,12}(知道|知晓|得知)|(知道|知晓).{0,40}(了吗|了么|吗)|分别(知道|知晓|获知)(什么|哪些)|\bdid .{1,32} know\b`)

// A reader may ask whether a character knew a revealed fact. A reviewed
// statement *about* ignorance can answer that, but cannot be voiced as something
// the character knew. These cards retain the distinction in the reader receipt.
func asksKnowledgeAssessment(question string) bool {
	return !roleVoice.MatchString(question) && observedKnowledge.MatchString(question)
}

// Scope no more than the first two visible passages, withholding the final passage
// when the chapter has two or more. An existing earlier reader anchor still wins.
func openingAnchor(ctx context.Context, tx pgx.Tx, work string, version int64, chapter, anchor string) (string, error) {
	if anchor == "unresolved" {
		// An explicit opening can use this bounded preview without saved progress.
		anchor = ""
	}
	rows, err := tx.Query(ctx, q.Knowledge, work, version, chapter, "", "search_evidence", "", false)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var first []string
	for rows.Next() {
		var id, kind, title, text, href, source, aliases string
		var position int
		if err := rows.Scan(&id, &kind, &title, &text, &href, &source, &aliases, &position); err != nil {
			return "", err
		}
		key := "reading-" + id[strings.LastIndexByte(id, '/')+1:]
		if _, fragment, ok := strings.Cut(href, "#"); ok {
			key = fragment
		}
		first = append(first, key)
		if len(first) == 3 {
			break
		}
	}
	if err := rows.Err(); err != nil || len(first) == 0 {
		return "", err
	}
	limit := 0
	if len(first) >= 3 {
		limit = 1
	}
	if anchor != "" {
		// Unknown/earlier saved positions must never expand to the preview.
		// Check the bounded passage against the original visible result.
		rows.Close()
		scoped, err := tx.Query(ctx, q.Knowledge, work, version, chapter, "", "search_evidence", anchor, false)
		if err != nil {
			return "", err
		}
		defer scoped.Close()
		n := 0
		for scoped.Next() {
			n++
			if n > limit {
				break
			}
		}
		if err := scoped.Err(); err != nil {
			return "", err
		}
		if n == 0 {
			return "", nil
		}
		if n <= limit {
			return anchor, nil
		}
	}
	return first[limit], nil
}
