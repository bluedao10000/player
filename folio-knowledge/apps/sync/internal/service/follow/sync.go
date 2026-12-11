package follow

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Options struct {
	Once     bool
	Source   string
	Subjects string
}

type collector struct {
	api, regionURL string
	http           *http.Client
	now            time.Time
}

func SupportsSource(name string) bool {
	return name == "" || name == bangumi || name == regional
}

func Run(ctx context.Context, db *pgxpool.Pool, options Options) error {
	api, err := endpoint("FOLIO_FOLLOW_BANGUMI_URL", "https://api.bgm.tv")
	if err != nil {
		return err
	}
	regions, err := endpoint("FOLIO_FOLLOW_BANGUMI_DATA_URL", "https://cdn.jsdelivr.net/npm/bangumi-data@0.3/dist/data.json")
	if err != nil {
		return err
	}
	ids, err := subjectIDs(options.Subjects, os.Getenv("FOLIO_FOLLOW_SUBJECTS"))
	if err != nil {
		return err
	}
	worker := collector{api: api, regionURL: regions, http: &http.Client{Timeout: 25 * time.Second}}
	ticker := time.NewTicker(30 * time.Minute)
	defer ticker.Stop()
	for {
		worker.now = time.Now()
		if err := worker.cycle(ctx, store{db}, options.Source, ids); err != nil && ctx.Err() == nil {
			if options.Once {
				return err
			}
			log.Printf("anime follow sync: %v", err)
		}
		if options.Once {
			return ctx.Err()
		}
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
	}
}

func (c collector) cycle(ctx context.Context, s store, source string, explicit []string) error {
	var failures []error
	var synced int
	collect := func(source, scope string, load fetch) {
		if ctx.Err() != nil {
			return
		}
		if err := s.collect(ctx, source, scope, load); err != nil {
			failures = append(failures, fmt.Errorf("%s/%s: %w", source, scope, err))
			return
		}
		synced++
	}

	if source != regional {
		collect(bangumi, "calendar", c.calendar)
	}
	calendar, err := s.calendarTargets(ctx)
	if err != nil {
		failures = append(failures, err)
	}
	manual, err := s.explicitTargets(ctx, explicit)
	if err != nil {
		failures = append(failures, err)
	}
	known := make(map[string]target, len(calendar)+len(manual))
	for _, work := range manual {
		known[work.ID] = work
	}
	for _, work := range calendar {
		known[work.ID] = work
	}
	if source != bangumi {
		collect(regional, "current", func(ctx context.Context, etag string) (snapshot, error) {
			return c.regions(ctx, known, etag)
		})
	}
	if source != regional {
		// Calendar popularity ranks the discovery queue. Explicitly followed works always run.
		top := calendar[:min(20, len(calendar))]
		picked := make(map[string]target)
		for _, work := range top {
			picked[work.ID] = work
		}
		for _, work := range manual {
			picked[work.ID] = known[work.ID]
		}
		ids := make([]string, 0, len(picked))
		for id := range picked {
			ids = append(ids, id)
		}
		slices.Sort(ids)
		for _, id := range ids {
			work := picked[id]
			scope := "episodes:" + id
			collect(bangumi, scope, func(ctx context.Context, _ string) (snapshot, error) {
				pending, err := s.pendingEpisodes(ctx, scope)
				if err != nil {
					return snapshot{}, err
				}
				return c.episodes(ctx, work, pending)
			})
		}
	}

	if err := errors.Join(failures...); err != nil {
		if synced == 0 {
			return err
		}
		log.Printf("anime follow sync saved %d scopes with partial failures: %v", synced, err)
		return nil
	}
	log.Printf("anime follow sync refreshed %d scopes", synced)
	return nil
}

func (s store) calendarTargets(ctx context.Context) ([]target, error) {
	rows, err := s.db.Query(ctx, `
SELECT w.external_work_id, w.season_year, w.season
FROM anime_follow_records w JOIN anime_follow_source_status st USING (source, scope)
LEFT JOIN anime_follow_records p ON p.source=w.source AND p.scope=w.scope
	AND p.external_work_id=w.external_work_id AND p.kind='popularity'
WHERE w.source='bangumi' AND w.scope='calendar' AND w.kind='work' AND w.fetched_at=st.last_success_at
ORDER BY (p.payload->>'watching')::int DESC NULLS LAST, w.external_work_id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[target])
}

func (s store) explicitTargets(ctx context.Context, ids []string) ([]target, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := s.db.Query(ctx, `
SELECT id, CASE WHEN count(DISTINCT w.id)=1 THEN min(w.season_year) END,
       CASE WHEN count(DISTINCT w.id)=1 THEN min(upper(w.season)) FILTER (WHERE upper(w.season) IN ('WINTER','SPRING','SUMMER','FALL')) END
FROM unnest($1::text[]) AS ids(id)
LEFT JOIN work_sources ws ON ws.provider='bangumi' AND ws.external_id=ids.id
LEFT JOIN works w ON w.id=ws.work_id AND w.active
GROUP BY id`, ids)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[target])
}

func endpoint(name, fallback string) (string, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.Scheme != "https" && parsed.Scheme != "http" ||
		parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("%s must be an HTTP(S) URL without credentials, query, or fragment", name)
	}
	return strings.TrimSuffix(raw, "/"), nil
}

func subjectIDs(values ...string) ([]string, error) {
	var ids []string
	for _, value := range values {
		for _, raw := range strings.Split(value, ",") {
			raw = strings.TrimSpace(raw)
			if raw == "" {
				continue
			}
			id, err := strconv.Atoi(raw)
			if err != nil || id <= 0 {
				return nil, fmt.Errorf("invalid Bangumi subject ID %q", raw)
			}
			ids = append(ids, strconv.Itoa(id))
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids), nil
}

func (c collector) get(ctx context.Context, address, etag string, maxBytes int64, output any) (string, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "FolioAnimeSync/1.0 (https://github.com/bluedao10000/player)")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	response, err := c.http.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotModified && etag != "" {
		return etag, response.StatusCode, nil
	}
	if response.StatusCode != http.StatusOK {
		return "", response.StatusCode, fmt.Errorf("%s returned HTTP %d", req.URL.Path, response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return "", response.StatusCode, err
	}
	if int64(len(body)) > maxBytes {
		return "", response.StatusCode, fmt.Errorf("%s response exceeds byte limit", req.URL.Path)
	}
	if err := json.Unmarshal(body, output); err != nil {
		return "", response.StatusCode, err
	}
	return response.Header.Get("ETag"), response.StatusCode, nil
}
