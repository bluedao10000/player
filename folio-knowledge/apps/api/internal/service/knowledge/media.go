package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"anime-agent/api/internal/agentclient"
	queries "anime-agent/api/internal/repository/queries/knowledge"
)

type mediaJob struct {
	Art          json.RawMessage `json:"art,omitempty"`
	Batch        string          `json:"batch"`
	Position     int             `json:"position"`
	ReferenceSHA string          `json:"referenceSHA"`
	Attempt      int             `json:"attempt"`
	Slot         int             `json:"slot"`
	Round        int             `json:"round"`
	Step         string          `json:"step"`
	Focus        int             `json:"focus"`
	Reason       string          `json:"reason"`
	Correction   int             `json:"correction,omitempty"`
}
type mediaReply struct {
	State  string
	Result json.RawMessage
	Error  string
}

const mediaInputTooLarge = "媒体请求超过大小限制，请缩减输入后重试"

func pollMedia(ctx context.Context, target agentclient.Target, j mediaJob) (mediaReply, error) {
	var out mediaReply
	payload := struct {
		mediaJob
		ReviewVersion int `json:"reviewVersion,omitempty"`
	}{mediaJob: j}
	if j.Step == "review" || j.Step == "recheck" {
		payload.ReviewVersion = 2
		var art struct{ Placement string }
		if len(j.Art) > 0 && json.Unmarshal(j.Art, &art) == nil && art.Placement == "scene" {
			payload.ReviewVersion = 3
		}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return out, errors.New("invalid agent media request")
	}
	resp, err := agentclient.Do(ctx, target, agentclient.Media, agentclient.Args{}, body)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusRequestEntityTooLarge {
		return out, agentclient.ErrTooLarge
	}
	if resp.StatusCode != http.StatusOK {
		return out, agentclient.HTTPError(target, agentclient.Media, resp.StatusCode)
	}
	if err = agentclient.ReadJSON(resp.Body, 5<<20, &out); err != nil {
		return out, err
	}
	if out.State != "running" && out.State != "done" && out.State != "failed" {
		return out, agentclient.ErrInvalidReply
	}
	out.Error = target.Redact(out.Error)
	if len(out.Result) > 0 && (out.State == "failed" || j.Step == "review" || j.Step == "recheck") {
		out.Result = target.RedactJSON(out.Result)
	}
	return out, nil
}

func advanceMedia(ctx context.Context, conn *pgx.Conn, j mediaJob, reply mediaReply) error {
	var r struct {
		Decision, Reason, Image, Phone, SHA, Reference_SHA string
		Focus                                              int
	}
	var art struct {
		Kind          string
		CompanionCard bool
	}
	if len(j.Art) > 0 {
		if err := json.Unmarshal(j.Art, &art); err != nil {
			return err
		}
	}
	next, round, focus, reason := "", j.Round, j.Focus, j.Reason
	attempt := 1
	switch reply.State {
	case "running":
		return nil
	case "failed":
		next = "failed"
		reason = reply.Error
		var diagnostic struct {
			ProviderError struct {
				Action string `json:"action"`
				Status int    `json:"status"`
			} `json:"provider_error"`
		}
		if len(reply.Result) > 0 {
			if err := json.Unmarshal(reply.Result, &diagnostic); err != nil {
				return err
			}
		}
		action := diagnostic.ProviderError.Action
		if action == "moderation" {
			next = "held"
		}
		// Older durable tasks may only carry the HTTP status.
		legacyTransient := action == "" && (reason == "模型服务 HTTP 429" ||
			(len(reason) == len("模型服务 HTTP 500") && strings.HasPrefix(reason, "模型服务 HTTP 5")))

		retryReview := art.CompanionCard && j.Step == "review" && j.Attempt == 1 &&
			action == "retry" && diagnostic.ProviderError.Status == http.StatusTooManyRequests
		if retryReview || !art.CompanionCard && (j.Attempt < 3 && (action == "retry" || legacyTransient) || j.Attempt == 1 && strings.HasPrefix(reason, "EACCES:")) {
			next = j.Step
			attempt = j.Attempt + 1
			reason = j.Reason
		}
	case "done":
		if err := json.Unmarshal(reply.Result, &r); err != nil {
			return err
		}
		switch j.Step {
		case "reference":
			if len(r.Reference_SHA) != 64 {
				return fmt.Errorf("missing reference fingerprint")
			}
			next = "generate"
			j.ReferenceSHA = r.Reference_SHA
		case "generate":
			if r.Image == "" || (!art.CompanionCard && r.Phone == "") || len(r.SHA) != 64 ||
				len(r.Reference_SHA) != 64 || (j.ReferenceSHA != "" && j.ReferenceSHA != r.Reference_SHA) {
				return fmt.Errorf("missing generated image manifest")
			}
			next = "review"
		case "recrop":
			if r.Phone == "" {
				return fmt.Errorf("missing revised crop")
			}
			next = "recheck"
		case "review", "recheck":
			reason = r.Reason
			switch {
			case r.Decision == "pass":
				next = "passed"
			case art.CompanionCard && (r.Decision == "redraw" || r.Decision == "recrop"):
				next = "held"
			case r.Decision == "recrop" && j.Step == "review" && r.Focus != j.Focus && r.Focus >= 0 && r.Focus <= 100:
				next = "recrop"
				focus = r.Focus
			case (r.Decision == "redraw" || r.Decision == "recrop") && j.Round == 1:
				next = "generate"
				round++
				focus = 40
			case r.Decision == "redraw" || r.Decision == "recrop":
				next = "held"
			default:
				return fmt.Errorf("unknown visual assessment")
			}
		}
	default:
		return fmt.Errorf("unknown task state")
	}
	return pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, queries.FinishMediaStep, j.Slot, j.Round, j.Step, reply.Result, reply.Error, j.Attempt)
		if err != nil {
			return err
		}
		if art.CompanionCard && j.Step == "generate" {
			if _, err = tx.Exec(ctx, queries.CompanionMediaGenerationReceipt, j.Slot, reply.Result); err != nil {
				return err
			}
		}
		if next == "passed" && art.CompanionCard {
			err = pgx.BeginFunc(ctx, tx, func(publication pgx.Tx) error {
				return publishCompanionRenditions(ctx, publication, j, art.Kind == "portrait", reply)
			})
			if errors.Is(err, errCompanionArtifactRejected) {
				next, reason = "held", err.Error()
				_, err = tx.Exec(ctx, queries.FinishMediaStep, j.Slot, j.Round, j.Step, reply.Result, reason, j.Attempt)
			}
			if err != nil {
				return err
			}
		} else if next == "passed" && (j.Batch == "bebop-portrait" || art.Kind == "portrait") {
			// Publish the derivative for this reviewed round in the same commit as
			// the pass. The source PNG and rejected rounds remain private.
			tag, err := tx.Exec(ctx, queries.PublishPortrait, j.Slot, j.Step, j.Attempt)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return fmt.Errorf("portrait slot %d missing matching render and review receipts", j.Slot)
			}
		}
		_, err = tx.Exec(ctx, queries.AdvanceCandidate, j.Slot, next, round, focus, reason, attempt, j.ReferenceSHA)
		return err
	})
}

// ResumeImageProviderFailures retries generation only when an earlier provider
// request failed. Finished images and quality decisions keep their identities.
func ResumeImageProviderFailures(ctx context.Context, db *pgxpool.Pool, world string) (int64, error) {
	if !planSlug.MatchString(world) {
		return 0, fmt.Errorf("无效作品标识")
	}
	result, err := db.Exec(ctx, queries.RequeueProviderFailures, world)
	return result.RowsAffected(), err
}

// ResumeCorrectedImage reopens only the named candidate after the operator has
// corrected its input. The provider receipt and prior attempt remain available.
func ResumeCorrectedImage(ctx context.Context, db *pgxpool.Pool, slot int) error {
	tag, err := db.Exec(ctx, queries.ResumeCorrectedImage, slot)
	if err == nil && tag.RowsAffected() != 1 {
		return fmt.Errorf("候选 %d 没有可恢复的输入错误", slot)
	}
	return err
}

// The advisory lock serializes admission across worker replicas. Polling reuses
// the Pi task identity even if the worker exits before committing its result.
func SyncMedia(ctx context.Context, db *pgxpool.Pool, target agentclient.Target) error {
	return syncMedia(ctx, db, target, 0)
}

func SyncCompanionMediaSlot(ctx context.Context, db *pgxpool.Pool, target agentclient.Target, slot int) error {
	if slot <= 0 {
		return fmt.Errorf("companion slot is required")
	}
	return syncMedia(ctx, db, target, slot)
}

func syncMedia(ctx context.Context, db *pgxpool.Pool, target agentclient.Target, slot int) error {
	if !target.Configured() {
		return agentclient.ErrNotConfigured
	}
	pc, err := db.Acquire(ctx)
	if err != nil {
		return err
	}
	defer pc.Release()
	var locked bool
	if err = pc.QueryRow(ctx, queries.TryLockMedia).Scan(&locked); err != nil || !locked {
		return err
	}
	defer pc.Exec(context.Background(), queries.UnlockMedia)
	rows, err := pc.Query(ctx, queries.NextCandidate, slot)
	if err != nil {
		return err
	}
	jobs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[mediaJob])
	if err != nil {
		return err
	}
	for _, j := range jobs {
		if j.Step == "queued" {
			j.Step = "generate"
			if _, err = pc.Exec(ctx, queries.StartGeneration, j.Slot); err != nil {
				return err
			}
		}
		if _, err = pc.Exec(ctx, queries.StartMediaStep, j.Slot, j.Round, j.Step, j.Attempt); err != nil {
			return err
		}
		reply, e := pollMedia(ctx, target, j)
		if errors.Is(e, agentclient.ErrTooLarge) {
			reply = mediaReply{
				State: "failed", Error: mediaInputTooLarge,
				Result: json.RawMessage(`{"provider_error":{"action":"correct_input"}}`),
			}
		} else if e != nil {
			return e
		}
		if e = advanceMedia(ctx, pc.Conn(), j, reply); e != nil {
			return e
		}
	}
	return nil
}
