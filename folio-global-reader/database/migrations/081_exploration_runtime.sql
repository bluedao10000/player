ALTER TABLE exploration_turns
 ADD COLUMN engine text CHECK (engine IN ('legacy_pi','go_v1')),
 ADD COLUMN policy_version text,
 ADD COLUMN allow_spoilers boolean,
 ADD COLUMN request_hash bytea,
 ADD COLUMN effective_chapter text,
 ADD COLUMN effective_scene text,
 ADD COLUMN frozen_members jsonb,
 ADD COLUMN lease_owner uuid,
 ADD COLUMN finished_at timestamptz,
 ADD COLUMN event_seq bigint NOT NULL DEFAULT 0,
 ADD COLUMN outcome text,
 ADD COLUMN error_code text,
 ADD COLUMN used_web boolean NOT NULL DEFAULT false,
 ADD COLUMN presentation jsonb CHECK (jsonb_typeof(presentation)='object'),
 ADD CONSTRAINT exploration_go_input CHECK (engine IS DISTINCT FROM 'go_v1' OR (
  policy_version IS NOT NULL AND allow_spoilers IS NOT NULL AND
  request_hash IS NOT NULL AND octet_length(request_hash)=32 AND
  effective_chapter IS NOT NULL AND effective_scene IS NOT NULL AND
  frozen_members IS NOT NULL AND jsonb_typeof(frozen_members)='array' AND
  presentation IS NOT NULL AND event_seq>=0)),
 ADD CONSTRAINT exploration_go_state CHECK (engine IS DISTINCT FROM 'go_v1' OR (
  attempts BETWEEN 0 AND 2 AND
  CASE WHEN status='running' THEN
   finished_at IS NULL AND
   CASE WHEN attempts=0 THEN lease_owner IS NULL AND lease_until IS NULL
        ELSE lease_owner IS NOT NULL AND lease_until IS NOT NULL END
  ELSE finished_at IS NOT NULL AND lease_owner IS NULL AND lease_until IS NULL END AND
  CASE WHEN status='failed' THEN
   outcome IS NOT DISTINCT FROM 'runtime_error' AND nullif(error_code,'') IS NOT NULL
  WHEN status='completed' THEN
   outcome IS NOT NULL AND answer_status IS NOT NULL AND error_code IS NULL AND
   CASE WHEN outcome IN ('local_answer','web_fallback') THEN answer_status IN ('full','limited')
        ELSE outcome IN ('spoiler_blocked','scope_consent_required','no_evidence') AND answer_status='gap' END
  ELSE outcome IS NULL AND error_code IS NULL END));

CREATE INDEX exploration_go_pending ON exploration_turns
 (lease_until NULLS FIRST,created_at,run_id) WHERE status='running' AND engine='go_v1';

ALTER TABLE exploration_calls
 ADD COLUMN attempt integer,
 ADD COLUMN finished_at timestamptz,
 ADD COLUMN error_code text;
CREATE INDEX exploration_call_attempt ON exploration_calls (run_id,attempt,id);
