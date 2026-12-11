package follow

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

const regional = "bangumi-data"

type regionDataset struct {
	SiteMeta map[string]struct {
		Type, URLTemplate string
		Regions           []string
	}
	Items []struct {
		Title, Type, Lang, Begin string
		Sites                    []struct {
			Site, ID, URL, Begin, End, Broadcast, Comment string
			Regions                                       []string
		}
	}
}

func (c collector) regions(ctx context.Context, known map[string]target, etag string) (snapshot, error) {
	// Re-read once a day to update the seasonal scope and newly matched local works.
	prefix := c.now.In(japan).Format(time.DateOnly) + " "
	etag, sameDay := strings.CutPrefix(etag, prefix)
	if !sameDay {
		etag = ""
	}
	var data regionDataset
	tag, status, err := c.get(ctx, c.regionURL, etag, 16<<20, &data)
	if err != nil {
		return snapshot{}, err
	}
	if status == http.StatusNotModified {
		return snapshot{ETag: prefix + etag, Unchanged: true}, nil
	}
	if len(data.SiteMeta) == 0 || len(data.Items) == 0 {
		return snapshot{}, fmt.Errorf("bangumi-data has no sites or works")
	}

	releases := make(map[string]record)
	start := seasonStart(c.now)
	end := start.AddDate(0, 3, 0)
	for _, work := range data.Items {
		if work.Type != "tv" && work.Type != "web" {
			continue
		}
		var subject string
		for _, site := range work.Sites {
			if id, err := strconv.Atoi(site.ID); site.Site == bangumi && err == nil && id > 0 {
				subject = strconv.Itoa(id)
				break
			}
		}
		if subject == "" {
			continue
		}
		target, listed := known[subject]
		begin, err := time.Parse(time.RFC3339, work.Begin)
		if !listed && (err != nil || begin.Before(start) || !begin.Before(end)) {
			continue
		}
		year, season := seasonOf(begin.In(japan).Format(time.DateOnly))
		if err != nil {
			year, season = target.Year, target.Season
		}
		for _, site := range work.Sites {
			meta := data.SiteMeta[site.Site]
			if meta.Type != "onair" {
				continue
			}
			address := site.URL
			if address == "" && site.ID != "" {
				address = strings.ReplaceAll(meta.URLTemplate, "{{id}}", site.ID)
			}
			link, err := url.Parse(address)
			if err != nil || link.Hostname() == "" || link.Scheme != "https" && link.Scheme != "http" {
				continue
			}
			regions := site.Regions
			if regions == nil {
				regions = meta.Regions
			}
			if len(regions) == 0 {
				regions = []string{"worldwide"}
			}
			siteID := site.ID
			if siteID == "" {
				siteID = address
			}

			for _, region := range regions {
				key := strings.Join([]string{subject, site.Site, siteID, work.Lang, region}, "|")
				payload := regionalSchedule{Title: work.Title, Language: work.Lang, Platform: site.Site,
					Begin: site.Begin, End: site.End, Broadcast: site.Broadcast, Comment: site.Comment}
				if previous, ok := releases[key]; ok {
					schedules := previous.Payload.([]regionalSchedule)
					if !slices.Contains(schedules, payload) {
						previous.Payload = append(schedules, payload)
						releases[key] = previous
					}
					continue
				}
				releases[key] = record{Key: key, Work: subject, Year: year, Season: season, Region: region,
					Kind: "schedule", URL: address, Payload: []regionalSchedule{payload}}
			}
		}
	}
	records := make([]record, 0, len(releases))
	for _, release := range releases {
		schedules := release.Payload.([]regionalSchedule)
		slices.SortFunc(schedules, func(a, b regionalSchedule) int {
			return cmp.Or(cmp.Compare(a.Begin, b.Begin), cmp.Compare(a.End, b.End),
				cmp.Compare(a.Title, b.Title), cmp.Compare(a.Broadcast, b.Broadcast), cmp.Compare(a.Comment, b.Comment))
		})
		release.Payload = map[string]any{"schedules": schedules, "dataset": "https://github.com/bangumi-data/bangumi-data"}
		records = append(records, release)
	}
	if tag != "" {
		tag = prefix + tag
	}
	return snapshot{Records: records, ETag: tag}, nil
}

type regionalSchedule struct {
	Title     string `json:"title"`
	Language  string `json:"language"`
	Platform  string `json:"platform"`
	Begin     string `json:"begin"`
	End       string `json:"end"`
	Broadcast string `json:"broadcast"`
	Comment   string `json:"comment"`
}

func seasonStart(stamp time.Time) time.Time {
	stamp = stamp.In(japan)
	month := int(stamp.Month())
	return time.Date(stamp.Year(), time.Month((month-1)/3*3+1), 1, 0, 0, 0, 0, japan)
}
