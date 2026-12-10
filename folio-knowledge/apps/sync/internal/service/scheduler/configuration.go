package scheduler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"anime-agent/api/internal/agentclient"
	q "anime-agent/api/internal/repository/queries/knowledge"
	"anime-agent/api/internal/service/knowledge"
	"anime-agent/api/internal/service/modelusage"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const configurationInputTooLarge = "分集配置请求超过大小限制"

type configurationJob struct {
	Request, Call, World, Brief string
	Revision, Number            int
	Previous                    json.RawMessage
}

func prepareConfiguration(ctx context.Context, db *pgxpool.Pool, agent agentclient.Target) error {
	if !agent.Configured() {
		return agentclient.ErrNotConfigured
	}
	var job configurationJob
	var input []byte
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.Configuration["Expire"]); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, q.Configuration["Next"]).Scan(&job.Request, &job.Revision, &job.World, &job.Number, &job.Brief, &job.Previous)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		call := modelusage.NewID()
		var reason string
		if len(job.Previous) == 0 {
			reason = "缺少可复用的同版来源配置"
		} else {
			input, reason = configurationPayload(job)
		}
		if reason != "" {
			if _, err = tx.Exec(ctx, q.Configuration["Start"], call, job.Request, job.Revision, job.Number); err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, q.Configuration["Finish"], call, reason, false); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, q.Configuration["Stage"], job.Request, job.Revision, "blocked")
			return err
		}
		var ok bool
		if err = tx.QueryRow(ctx, q.Configuration["Reserve"], job.Request, call).Scan(&ok); err != nil || !ok {
			return err
		}
		job.Call = call
		_, err = tx.Exec(ctx, q.Configuration["Start"], call, job.Request, job.Revision, job.Number)
		return err
	})
	if err != nil || job.Call == "" {
		return err
	}

	result, usage, reason := generateConfiguration(ctx, agent, agentclient.UUID(job.Call), input)
	finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	return pgx.BeginFunc(finishCtx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(finishCtx, q.SettlePlanDraft, job.Request, job.Call, usage); err != nil {
			return err
		}
		if reason == "" && len(result.Outline) > 0 {
			tag, err := tx.Exec(finishCtx, q.Configuration["SaveOutline"], job.Request, job.Revision, job.Number, result.Outline)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				reason = "提纲保存前制作计划已变化"
			}
		} else if reason == "" {
			err := pgx.BeginFunc(finishCtx, tx, func(registration pgx.Tx) error {
				return knowledge.RegisterEpisodeConfiguration(finishCtx, registration, job.Request, job.Revision, job.Number, job.Previous, result)
			})
			if err != nil {
				reason = "分集配置结果未能登记"
			}
		}
		var recordedError *string
		if reason != "" {
			recordedError = &reason
		}
		tag, err := tx.Exec(finishCtx, q.Configuration["Finish"], job.Call, recordedError, reason == "" && len(result.Outline) == 0)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errors.New("配置租约已过期")
		}
		if reason == "" {
			return nil
		}
		var attempts int
		if err = tx.QueryRow(finishCtx, q.Configuration["Attempts"], job.Request, job.Revision, job.Number).Scan(&attempts); err != nil {
			return err
		}
		if usage == nil || attempts >= 2 || (usage != nil && *usage == 0) {
			_, err = tx.Exec(finishCtx, q.Configuration["Stage"], job.Request, job.Revision, "blocked")
		}
		return err
	})
}

func configurationPayload(job configurationJob) ([]byte, string) {
	input, err := json.Marshal(map[string]any{"previous": job.Previous, "number": job.Number, "brief": job.Brief})
	if err != nil {
		return nil, "无法构造分集配置请求"
	}
	if agentclient.CheckBody(agentclient.Configuration, input) != nil {
		return nil, configurationInputTooLarge
	}
	return input, ""
}

func generateConfiguration(ctx context.Context, agent agentclient.Target, call agentclient.UUID, input []byte) (knowledge.EpisodeConfiguration, *int64, string) {
	var result struct {
		knowledge.EpisodeConfiguration
		Tokens *int64 `json:"tokens"`
		Error  string `json:"error"`
	}
	response, err := agentclient.Do(ctx, agent, agentclient.Configuration, agentclient.Args{ID: call}, input)
	if err != nil {
		return knowledge.EpisodeConfiguration{}, nil, "分集配置调用中断，等待用量对账"
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || agentclient.ReadJSON(response.Body, 128<<10, &result) != nil ||
		result.Tokens == nil || *result.Tokens < 0 {
		return knowledge.EpisodeConfiguration{}, nil, "分集配置调用缺少可核对的用量回执"
	}
	if result.Error != "" {
		return knowledge.EpisodeConfiguration{}, result.Tokens, "分集配置生成失败"
	}
	selected := bytes.TrimSpace(result.Spec)
	if len(result.Spec) == 0 {
		selected = bytes.TrimSpace(result.Outline)
	}
	// ReadJSON has already validated syntax. The selected value must be an object.
	if *result.Tokens == 0 || (len(result.Spec) == 0) == (len(result.Outline) == 0) ||
		len(selected) == 0 || selected[0] != '{' {
		return knowledge.EpisodeConfiguration{}, result.Tokens, "分集配置结果不完整"
	}
	return result.EpisodeConfiguration, result.Tokens, ""
}
