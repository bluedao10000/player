package scheduler

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"anime-agent/api/internal/agentclient"
	q "anime-agent/api/internal/repository/queries/knowledge"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const planInputTooLarge = "规划请求超过大小限制"

func draftPlan(ctx context.Context, db *pgxpool.Pool, agent agentclient.Target) error {
	if !agent.Configured() {
		return agentclient.ErrNotConfigured
	}
	var id, call string
	var rev int
	var gaps []int32
	var payload []byte
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var callID string
		err := tx.QueryRow(ctx, q.ClaimPlanDraft).Scan(&id, &rev, &callID, &gaps, &payload)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if agentclient.CheckBody(agentclient.Planning, payload) != nil {
			_, err = tx.Exec(ctx, q.SavePlanDraft, id, rev, "blocked", planInputTooLarge, "planning")
			return err
		}
		var ok bool
		if err = tx.QueryRow(ctx, q.ReservePlanDraft, id, callID).Scan(&ok); err != nil || !ok {
			return err
		}
		call = callID
		_, err = tx.Exec(ctx, q.MarkPlanDrafting, id)
		return err
	})
	if err != nil || call == "" {
		return err
	}
	stage, brief, tokens := generatePlan(ctx, agent, agentclient.UUID(id), rev, gaps, payload)
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	return pgx.BeginFunc(finish, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(finish, q.SettlePlanDraft, id, call, tokens); err != nil {
			return err
		}
		_, err := tx.Exec(finish, q.SavePlanDraft, id, rev, stage, brief, "drafting_plan")
		return err
	})
}

func generatePlan(ctx context.Context, agent agentclient.Target, id agentclient.UUID, revision int, gaps []int32, payload []byte) (string, string, *int64) {
	const missing = "规划调用缺少可核对的用量回执"
	if revision < 0 {
		return "blocked", missing, nil
	}
	args := agentclient.Args{ID: id, Revision: uint64(revision), Attempt: 1}
	resp, err := agentclient.Do(ctx, agent, agentclient.Planning, args, payload)
	if errors.Is(err, agentclient.ErrTooLarge) {
		return "blocked", planInputTooLarge, nil
	}
	if err != nil {
		return "blocked", missing, nil
	}
	defer resp.Body.Close()
	var reply struct {
		Tokens *int64
		Value  struct {
			Episodes []int32
			Brief    string
		}
	}
	if resp.StatusCode != http.StatusOK || agentclient.ReadJSON(resp.Body, 64000, &reply) != nil ||
		reply.Tokens == nil || *reply.Tokens <= 0 {
		return "blocked", missing, nil
	}
	if !slices.Equal(reply.Value.Episodes, gaps) || strings.TrimSpace(reply.Value.Brief) == "" {
		return "blocked", "规划结果与已确认的分集缺口不一致", reply.Tokens
	}
	return "plan_validated", agent.Redact(reply.Value.Brief), reply.Tokens
}
