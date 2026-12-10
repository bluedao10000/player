package modelusage

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"anime-agent/api/internal/agentclient"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Delivery struct {
	ID    string `json:"event_id"`
	Event Event  `json:"event"`
}

// Pull acknowledges only after every receipt has committed in delivery order.
func Pull(ctx context.Context, db *pgxpool.Pool, target agentclient.Target) error {
	return pull(ctx, target, func(ctx context.Context, event Event) error {
		return Save(ctx, db, event)
	})
}

func pull(ctx context.Context, target agentclient.Target, save func(context.Context, Event) error) error {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	resp, err := agentclient.Do(ctx, target, agentclient.Usage, agentclient.Args{}, nil)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return agentclient.HTTPError(target, agentclient.Usage, resp.StatusCode)
	}
	var batch []struct {
		ID    agentclient.UUID `json:"event_id"`
		Event *Event           `json:"event"`
	}
	err = agentclient.ReadJSON(resp.Body, 2<<20, &batch)
	resp.Body.Close()
	if err != nil {
		return err
	}
	if len(batch) > 50 {
		return agentclient.ErrInvalidReply
	}
	seen := make(map[agentclient.UUID]bool, len(batch))
	ids := make([]agentclient.UUID, 0, len(batch))
	for _, d := range batch {
		if !d.ID.Valid() || seen[d.ID] || d.Event == nil {
			return agentclient.ErrInvalidReply
		}
		seen[d.ID] = true
		ids = append(ids, d.ID)
	}
	if len(ids) == 0 {
		return nil
	}
	for _, d := range batch {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err = save(ctx, *d.Event); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errors.New("model usage receipt could not be committed")
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return errors.New("model usage acknowledgement could not be encoded")
	}
	ack, err := agentclient.Do(ctx, target, agentclient.Acknowledge, agentclient.Args{}, data)
	if err != nil {
		return err
	}
	defer ack.Body.Close()
	if ack.StatusCode != http.StatusNoContent {
		return agentclient.HTTPError(target, agentclient.Acknowledge, ack.StatusCode)
	}
	return nil
}
