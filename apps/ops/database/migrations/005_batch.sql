BEGIN;
SELECT pg_advisory_xact_lock(hashtext('folio-ops.batch.005'));
CREATE SCHEMA IF NOT EXISTS batch;
ALTER TABLE growth.packs DROP CONSTRAINT IF EXISTS packs_status_check;
ALTER TABLE growth.packs ADD CONSTRAINT packs_status_check CHECK (status IN ('DRAFT','APPROVED','PUBLISHED','ARCHIVED','RETURNED'));
CREATE TABLE IF NOT EXISTS batch.jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 batch_id uuid NOT NULL, ordinal int NOT NULL, spec jsonb NOT NULL,
 source_id uuid REFERENCES growth.packs(id), rework boolean NOT NULL DEFAULT false,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','checking','passed','flagged','failed','cancelled')),
 lease uuid, expires timestamptz, attempts int NOT NULL DEFAULT 0,
 material text, report jsonb, issue text, created timestamptz NOT NULL DEFAULT now(),
 updated timestamptz NOT NULL DEFAULT now(), UNIQUE(batch_id,ordinal)
);
CREATE INDEX IF NOT EXISTS jobs_queue ON batch.jobs(state,created,ordinal);
CREATE UNIQUE INDEX IF NOT EXISTS one_rework ON batch.jobs(source_id) WHERE rework AND state <> 'cancelled';
CREATE TABLE IF NOT EXISTS batch.returns (
 pack_id uuid PRIMARY KEY REFERENCES growth.packs(id), reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 reviewer text NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
DO $$BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='folio_ops_runtime') THEN
 GRANT USAGE ON SCHEMA batch TO folio_ops_runtime;
 GRANT SELECT,INSERT,UPDATE ON batch.jobs TO folio_ops_runtime;
 GRANT SELECT,INSERT ON batch.returns TO folio_ops_runtime;
 END IF;
END$$;
COMMIT;
