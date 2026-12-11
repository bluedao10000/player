package follow

import (
	"cmp"
	"context"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

const bangumi = "bangumi"

var japan = time.FixedZone("JST", 9*60*60)

type calendarDay struct {
	Weekday struct{ ID int }
	Items   []struct {
		ID         int
		Type       int
		Name       string
		NameCN     string `json:"name_cn"`
		AirDate    string `json:"air_date"`
		Collection struct{ Doing *int }
	}
}

func (c collector) calendar(ctx context.Context, _ string) (snapshot, error) {
	var days []calendarDay
	if _, _, err := c.get(ctx, c.api+"/calendar", "", 4<<20, &days); err != nil {
		return snapshot{}, err
	}
	var records []record
	weekly := make(map[int]record)
	for _, day := range days {
		if day.Weekday.ID < 1 || day.Weekday.ID > 7 {
			return snapshot{}, fmt.Errorf("invalid calendar weekday %d", day.Weekday.ID)
		}
		for _, work := range day.Items {
			if work.Type != 2 {
				continue
			}
			if work.ID < 1 || strings.TrimSpace(work.Name) == "" {
				return snapshot{}, fmt.Errorf("invalid calendar title %d", work.ID)
			}
			id := strconv.Itoa(work.ID)
			date, precision := airDate(work.AirDate)
			year, season := seasonOf(date)
			if date == "" && precision == "month" {
				year, season = seasonOf(strings.TrimSpace(work.AirDate) + "-01")
			}
			subject := "https://bgm.tv/subject/" + id
			item := record{Work: id, Year: year, Season: season, Region: "und", URL: subject}
			schedule, existing := weekly[work.ID]
			if !existing {
				item.Key, item.Kind = id+":work", "work"
				item.Payload = map[string]any{"title": work.Name, "title_zh": work.NameCN, "first_air_date": date,
					"source_air_date": work.AirDate, "precision": precision}
				records = append(records, item)
				item.Key, item.Kind = id+":doing", "popularity"
				item.Payload = map[string]any{"watching": work.Collection.Doing}
				records = append(records, item)
				schedule = item
				schedule.Key, schedule.Kind = id+":weekly", "schedule"
				schedule.Payload = []int{}
			}
			weekdays := schedule.Payload.([]int)
			if !slices.Contains(weekdays, day.Weekday.ID) {
				schedule.Payload = append(weekdays, day.Weekday.ID)
			}
			weekly[work.ID] = schedule
		}
	}
	for _, schedule := range weekly {
		weekdays := schedule.Payload.([]int)
		slices.Sort(weekdays)
		schedule.Payload = map[string]any{"weekdays": weekdays}
		records = append(records, schedule)
	}
	if len(records) == 0 {
		return snapshot{}, fmt.Errorf("Bangumi calendar contains no anime")
	}
	return snapshot{Records: records}, nil
}

type episodeItem struct {
	ID, Type                      int
	Ep, Sort                      float64
	SubjectID                     int    `json:"subject_id"`
	NameCN                        string `json:"name_cn"`
	Airdate, Name, Desc, Duration string
}

type episodePage struct {
	Total *int
	Data  []episodeItem
}

type target struct {
	ID     string
	Year   *int
	Season *string
}

func (c collector) episodes(ctx context.Context, work target, pending map[int]bool) (snapshot, error) {
	const perPage = 100
	const maxEpisodes = 3000
	var episodes []episodeItem
	total := -1
	seen := make(map[int]bool)
	for offset := 0; offset <= maxEpisodes; {
		query := url.Values{"subject_id": {work.ID}, "type": {"0"}, "limit": {strconv.Itoa(perPage)}, "offset": {strconv.Itoa(offset)}}
		var page episodePage
		if _, _, err := c.get(ctx, c.api+"/v0/episodes?"+query.Encode(), "", 8<<20, &page); err != nil {
			return snapshot{}, err
		}
		if page.Total == nil || *page.Total > maxEpisodes || *page.Total < offset+len(page.Data) || page.Data == nil ||
			(total >= 0 && total != *page.Total) || (len(page.Data) == 0 && offset < *page.Total) {
			return snapshot{}, fmt.Errorf("Bangumi episode listing changed during pagination")
		}
		total = *page.Total
		for _, episode := range page.Data {
			if episode.ID <= 0 || episode.Type != 0 || episode.SubjectID != 0 && strconv.Itoa(episode.SubjectID) != work.ID ||
				seen[episode.ID] {
				return snapshot{}, fmt.Errorf("invalid or repeated episode %d for subject %s", episode.ID, work.ID)
			}
			seen[episode.ID] = true
			episodes = append(episodes, episode)
		}
		offset += len(page.Data)
		if offset == total {
			var records []record
			for _, episode := range recentEpisodes(episodes, c.now, pending) {
				records = append(records, episodeRecords(work, episode, c.now)...)
			}
			return snapshot{Records: records}, nil
		}
	}
	return snapshot{}, fmt.Errorf("Bangumi episode listing has too many pages")
}

func recentEpisodes(episodes []episodeItem, now time.Time, pending map[int]bool) []episodeItem {
	const window = 6
	slices.SortFunc(episodes, func(a, b episodeItem) int {
		return cmp.Or(cmp.Compare(a.Sort, b.Sort), cmp.Compare(a.Ep, b.Ep), cmp.Compare(a.ID, b.ID))
	})
	today := now.In(japan).Format(time.DateOnly)
	current := -1
	for i, episode := range episodes {
		if date, _ := airDate(episode.Airdate); date != "" && date <= today {
			current = i
		}
	}
	first, end := max(0, current-window+1), min(len(episodes), current+window+1)
	var recent []episodeItem
	for i, episode := range episodes {
		if i >= first && i < end || pending[episode.ID] {
			recent = append(recent, episode)
		}
	}
	return recent
}

func episodeRecords(work target, episode episodeItem, now time.Time) []record {
	date, precision := airDate(episode.Airdate)
	id := strconv.Itoa(episode.ID)
	item := record{Work: work.ID, Year: work.Year, Season: work.Season, Region: "und", URL: "https://bgm.tv/ep/" + id}
	number := int(episode.Ep)
	if number > 0 && float64(number) == episode.Ep {
		item.Episode = &number
	}
	item.Key, item.Kind = id+":episode", "episode"
	item.Payload = map[string]any{"title": episode.Name, "title_zh": episode.NameCN, "summary": episode.Desc, "duration": episode.Duration,
		"source_episode_number": episode.Ep, "source_sort": episode.Sort}
	schedule := item
	schedule.Key, schedule.Kind = id+":schedule", "schedule"
	schedule.Payload = map[string]any{"air_date": date, "source_air_date": episode.Airdate,
		"status": airStatus(date, now), "precision": precision}
	return []record{item, schedule}
}

func airStatus(date string, now time.Time) string {
	if date == "" {
		return "undated"
	}
	today := now.In(japan).Format(time.DateOnly)
	switch strings.Compare(date, today) {
	case -1:
		return "date_passed"
	case 0:
		return "today"
	default:
		return "scheduled"
	}
}

func airDate(value string) (date, precision string) {
	value = strings.TrimSpace(value)
	if stamp, err := time.Parse("2006-1-2", value); err == nil {
		return stamp.Format(time.DateOnly), "date"
	}
	if _, err := time.Parse("2006-01", value); err == nil {
		return "", "month"
	}
	if _, err := time.Parse("2006", value); err == nil {
		return "", "year"
	}
	return "", "unknown"
}

func seasonOf(date string) (*int, *string) {
	stamp, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return nil, nil
	}
	names := []string{"WINTER", "SPRING", "SUMMER", "FALL"}
	year, season := stamp.Year(), names[(int(stamp.Month())-1)/3]
	return &year, &season
}
