BEGIN;
SELECT pg_advisory_xact_lock(hashtext('folio-ops.harness.009'));

-- Pre-upgrade pointers only identify the previous run. Never infer its traffic.
ALTER TABLE harness.release_pointers ADD COLUMN IF NOT EXISTS previous_rollout jsonb;

-- The old controller could leave an unmonitored candidate at 100% after
-- rollback. Retire only those pointers, retaining their run and an audit trail.
WITH unsafe AS (
  SELECT * FROM harness.release_pointers
  WHERE state = 'rolled_back' AND active_candidate_id <> 'baseline'
  FOR UPDATE
), retired AS (
  UPDATE harness.release_pointers AS p
     SET canary_percent = 0, active_candidate_id = 'baseline',
         active_run_id = NULL, active_artifact_sha256 = NULL,
         previous_candidate_id = 'baseline', previous_run_id = NULL,
         previous_artifact_sha256 = NULL, previous_rollout = NULL,
         version = p.version + 1, updated_at = now(), updated_by = 'migration-009',
         last_reason = '旧版回滚缺少可信流量比例，已退回基线'
    FROM unsafe AS u
   WHERE p.task_family = u.task_family
  RETURNING p.task_family, u.active_candidate_id, u.canary_percent, u.active_run_id,
            u.active_artifact_sha256, p.updated_by, p.last_reason
)
INSERT INTO harness.release_audit (
  task_family, action, from_state, to_state, from_candidate_id, to_candidate_id,
  from_canary_percent, to_canary_percent, run_id, artifact_sha256, actor, reason
)
SELECT task_family, 'auto_rollback', 'rolled_back', 'rolled_back', active_candidate_id, 'baseline',
       canary_percent, 0, active_run_id, active_artifact_sha256, updated_by, last_reason
FROM retired;

COMMIT;
