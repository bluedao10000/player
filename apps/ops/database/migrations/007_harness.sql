BEGIN;
SELECT pg_advisory_xact_lock(hashtext('folio-ops.harness.007'));
CREATE SCHEMA IF NOT EXISTS harness;

CREATE TABLE IF NOT EXISTS harness.eval_runs (
  run_id text PRIMARY KEY,
  schema_version text NOT NULL,
  task_family text NOT NULL CHECK (task_family IN ('role-dialogue', 'story-qa')),
  source text NOT NULL,
  manifest_id text NOT NULL,
  manifest_hash text NOT NULL,
  fixture_set_id text NOT NULL,
  training_hash text NOT NULL,
  baseline_candidate_id text NOT NULL,
  selected_candidate_id text NOT NULL,
  candidate_config jsonb NOT NULL,
  quality_gate_status text NOT NULL CHECK (quality_gate_status IN ('PASS', 'FAIL')),
  quality_gate jsonb NOT NULL,
  staging_status text NOT NULL CHECK (staging_status IN ('PASS', 'FAIL')),
  staging_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  baseline_summary jsonb NOT NULL,
  candidate_summary jsonb NOT NULL,
  pairwise jsonb NOT NULL,
  metrics jsonb NOT NULL,
  latency jsonb NOT NULL,
  trace_summary jsonb NOT NULL,
  artifact jsonb NOT NULL,
  artifact_sha256 text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  imported_by text NOT NULL DEFAULT 'operator'
);

CREATE INDEX IF NOT EXISTS harness_eval_runs_family_created
  ON harness.eval_runs (task_family, created_at DESC, imported_at DESC);

CREATE TABLE IF NOT EXISTS harness.release_pointers (
  task_family text PRIMARY KEY CHECK (task_family IN ('role-dialogue', 'story-qa')),
  state text NOT NULL DEFAULT 'baseline' CHECK (state IN ('baseline', 'canary', 'active', 'rolled_back')),
  canary_percent integer NOT NULL DEFAULT 0 CHECK (canary_percent BETWEEN 0 AND 100),
  active_candidate_id text NOT NULL DEFAULT 'baseline',
  active_run_id text REFERENCES harness.eval_runs(run_id) ON DELETE RESTRICT,
  active_artifact_sha256 text,
  previous_candidate_id text NOT NULL DEFAULT 'baseline',
  previous_run_id text REFERENCES harness.eval_runs(run_id) ON DELETE RESTRICT,
  previous_artifact_sha256 text,
  thresholds jsonb NOT NULL DEFAULT '{"maxErrorRate":0.05,"maxTimeoutRate":0.05,"maxQualityRegression":0.03}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'system',
  last_reason text NOT NULL DEFAULT 'initial baseline pointer'
);

INSERT INTO harness.release_pointers (task_family)
VALUES ('role-dialogue'), ('story-qa')
ON CONFLICT (task_family) DO NOTHING;

CREATE TABLE IF NOT EXISTS harness.release_audit (
  id bigserial PRIMARY KEY,
  task_family text NOT NULL CHECK (task_family IN ('role-dialogue', 'story-qa')),
  action text NOT NULL CHECK (action IN ('import', 'promote', 'rollback', 'auto_rollback', 'update_thresholds')),
  from_state text,
  to_state text NOT NULL,
  from_candidate_id text,
  to_candidate_id text NOT NULL,
  from_canary_percent integer,
  to_canary_percent integer NOT NULL,
  run_id text REFERENCES harness.eval_runs(run_id) ON DELETE RESTRICT,
  artifact_sha256 text,
  actor text NOT NULL,
  reason text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS harness_release_audit_family_created
  ON harness.release_audit (task_family, created_at DESC, id DESC);

DO $$BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='folio_ops_runtime') THEN
    GRANT USAGE ON SCHEMA harness TO folio_ops_runtime;
    GRANT SELECT, INSERT ON harness.eval_runs TO folio_ops_runtime;
    GRANT SELECT, INSERT, UPDATE ON harness.release_pointers TO folio_ops_runtime;
    GRANT SELECT, INSERT ON harness.release_audit TO folio_ops_runtime;
    GRANT USAGE, SELECT ON SEQUENCE harness.release_audit_id_seq TO folio_ops_runtime;
  END IF;
END$$;
COMMIT;
