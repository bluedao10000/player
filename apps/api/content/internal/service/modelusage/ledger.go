// Package modelusage records provider consumption independently of the business result.
package modelusage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	usage "folio.local/apps/agent/modelusage"
	queries "folio.local/apps/api/content/internal/repository/queries/metering"
)

type Event = usage.Event
type TextParameters = usage.TextParameters

func NewID() string { return usage.NewID() }

func count(raw map[string]json.RawMessage, names ...string) *int64 {
	for _, key := range names {
		var n *int64
		if json.Unmarshal(raw[key], &n) == nil && n != nil && *n >= 0 {
			return n
		}
	}
	return nil
}

// Keep provider unit breakdowns but never store provider output or request payloads.
func usageFields(raw map[string]json.RawMessage, depth int) map[string]any {
	out := map[string]any{}
	for key, v := range raw {
		if len(key) > 64 {
			continue
		}
		if n := count(raw, key); n != nil {
			out[key] = *n
			continue
		}
		if depth < 2 {
			var sub map[string]json.RawMessage
			if json.Unmarshal(v, &sub) == nil && len(sub) > 0 {
				out[key] = usageFields(sub, depth+1)
			}
		}
	}
	return out
}

func Save(ctx context.Context, db *pgxpool.Pool, e Event) error {
	if e.Started.IsZero() || strings.TrimSpace(e.Subject) == "" || e.Operation == "" || e.Endpoint == "" || e.Model == "" {
		return errors.New("incomplete model call identity")
	}
	var raw map[string]json.RawMessage
	_ = json.Unmarshal(e.Usage, &raw)
	input, output, total := count(raw, "input_tokens", "prompt_tokens"), count(raw, "output_tokens", "completion_tokens"), count(raw, "total_tokens")
	if total == nil && input != nil && output != nil && *input <= math.MaxInt64-*output {
		n := *input + *output
		total = &n
	}
	if e.Account == "" {
		e.Account = "default"
	}
	var usage any
	params := e.TextParameters
	hasTextParameters := params != nil && (params.ReasoningEffort != "" || params.Temperature != nil)
	if raw != nil || hasTextParameters {
		fields := usageFields(raw, 0)
		if hasTextParameters {
			fields["request_parameters"] = params
		}
		usage = fields
	}
	tag, err := db.Exec(ctx, queries.SaveModelCall, e.ID, e.Purpose, e.Operation, e.Subject, e.Endpoint, e.Model, e.Started, e.Finished, e.Outcome, e.Status, e.Request, e.Response, e.Resolved, usage, input, output, total, e.Images, e.Account, e.Size, e.Quality, e.IdempotencyKey)
	if err != nil || tag.RowsAffected() > 0 {
		return err
	}
	// A repeated terminal event or a late start is safe to acknowledge only
	// when its immutable identity (and any final receipt) agrees with storage.
	var identical bool
	err = db.QueryRow(ctx, queries.MatchExistingCall, e.ID, e.Purpose, e.Operation, e.Subject, e.Endpoint, e.Account, e.Model, e.Started, e.Outcome,
		e.Request, e.Response, e.Resolved, usage, e.Images, e.Status, e.Finished).Scan(&identical)
	if err == nil && !identical {
		return fmt.Errorf("conflicting receipt for model call %s", e.ID)
	}
	return err
}
