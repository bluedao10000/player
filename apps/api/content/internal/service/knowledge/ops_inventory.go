package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"folio.local/apps/api/content/internal/repository/queries/ops"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type OpsInventory struct {
	Works []OpsInventoryWork `json:"works"`
}

type OpsInventoryWork struct {
	Work           string                `json:"work"`
	Title          string                `json:"title"`
	ExternalWorkID *string               `json:"externalWorkId,omitempty"`
	UpdatedAt      time.Time             `json:"updatedAt"`
	Active         bool                  `json:"active"`
	Episodes       []OpsInventoryEpisode `json:"episodes"`
}

type OpsInventoryEpisode struct {
	Episode          int        `json:"episode"`
	Chapter          string     `json:"chapter"`
	Live             bool       `json:"live"`
	Withdrawn        bool       `json:"withdrawn"`
	Revision         int64      `json:"revision"`
	AiredAt          *time.Time `json:"airedAt,omitempty"`
	HasCatalogueCopy bool       `json:"hasCatalogueCopy"`
}

func ReadOpsInventory(ctx context.Context, db *pgxpool.Pool) (OpsInventory, error) {
	result := OpsInventory{Works: []OpsInventoryWork{}}
	rows, err := db.Query(ctx, ops.ReadInventory)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var work OpsInventoryWork
		if err := rows.Scan(&work.Work, &work.Title, &work.ExternalWorkID, &work.UpdatedAt, &work.Active, &work.Episodes); err != nil {
			return result, err
		}
		result.Works = append(result.Works, work)
	}
	return result, rows.Err()
}

type OpsSourceRecord struct {
	Key     string          `json:"record_key"`
	Work    string          `json:"external_work_id"`
	Year    *int            `json:"season_year,omitempty"`
	Season  *string         `json:"season,omitempty"`
	Episode *int            `json:"episode,omitempty"`
	Region  string          `json:"region"`
	Kind    string          `json:"kind"`
	URL     string          `json:"source_url"`
	Payload json.RawMessage `json:"payload"`
}

type OpsIngest struct {
	Source  string            `json:"source"`
	Scope   string            `json:"scope"`
	Records []OpsSourceRecord `json:"records"`
}

var ErrOpsInvalidSource = errors.New("invalid ops source records")

func bangumiSubjectID(value string) bool {
	id, err := strconv.ParseInt(value, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == value
}

func (input OpsIngest) valid() bool {
	subject, episodeScope := strings.CutPrefix(input.Scope, "episodes:")
	switch input.Source {
	case "bangumi":
		if input.Scope != "calendar" && (!episodeScope || !bangumiSubjectID(subject)) {
			return false
		}
	case "bangumi-data":
		if input.Scope != "current" {
			return false
		}
	default:
		return false
	}
	if input.Records == nil {
		return false
	}
	keys := make(map[string]bool, len(input.Records))
	for _, record := range input.Records {
		if strings.TrimSpace(record.Key) == "" || keys[record.Key] ||
			!bangumiSubjectID(record.Work) || (episodeScope && record.Work != subject) ||
			strings.TrimSpace(record.Region) == "" || !validCollectedURL(record.URL) ||
			len(record.Payload) == 0 || record.Payload[0] != '{' ||
			(record.Episode != nil && (*record.Episode <= 0 || *record.Episode > 2147483647)) ||
			(record.Year != nil && (*record.Year <= 0 || *record.Year > 2147483647)) {
			return false
		}
		if record.Season != nil {
			switch *record.Season {
			case "WINTER", "SPRING", "SUMMER", "FALL":
			default:
				return false
			}
		}
		switch record.Kind {
		case "work", "popularity":
			if record.Episode != nil {
				return false
			}
		case "episode":
			if record.Episode == nil {
				return false
			}
		case "schedule":
		default:
			return false
		}
		keys[record.Key] = true
	}
	return true
}

func IngestOpsSources(ctx context.Context, db *pgxpool.Pool, input OpsIngest) error {
	if !input.valid() {
		return ErrOpsInvalidSource
	}
	records, err := json.Marshal(input.Records)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		// Keep the source history cursor in commit order, including during handoff.
		if _, err := tx.Exec(ctx, ops.LockSourceHistory); err != nil {
			return err
		}
		var fetched time.Time
		err := tx.QueryRow(ctx, ops.RecordSourceSuccess, input.Source, input.Scope).Scan(&fetched)
		if err != nil || len(input.Records) == 0 {
			return err
		}
		// Compare complete normalized records, as in the collection store.
		_, err = tx.Exec(ctx, ops.UpdateSourceRecords, input.Source, input.Scope, fetched, records)
		return err
	})
}
