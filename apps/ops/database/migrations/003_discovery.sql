BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('folio-ops.discovery.003'));
CREATE SCHEMA IF NOT EXISTS discovery;

CREATE TABLE IF NOT EXISTS discovery.runs (
  mode text PRIMARY KEY CHECK (mode IN ('active', 'shadow')),
  lease uuid,
  lease_until timestamptz,
  last_success_at timestamptz,
  baseline_at timestamptz,
  inventory_failures integer NOT NULL DEFAULT 0,
  inventory_error text,
  mail_warning text
);

CREATE TABLE IF NOT EXISTS discovery.jobs (
  mode text NOT NULL REFERENCES discovery.runs(mode),
  key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('calendar', 'regions', 'episodes')),
  due_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  fast boolean NOT NULL DEFAULT true,
  baseline boolean NOT NULL DEFAULT true,
  work jsonb,
  lease uuid,
  lease_until timestamptz,
  failures integer NOT NULL DEFAULT 0,
  last_error text,
  last_success_at timestamptz,
  snapshot jsonb,
  PRIMARY KEY (mode, key)
);
CREATE INDEX IF NOT EXISTS discovery_jobs_due ON discovery.jobs (mode, kind, due_at) WHERE enabled;

CREATE TABLE IF NOT EXISTS discovery.rankings (
  mode text NOT NULL REFERENCES discovery.runs(mode),
  observed_at timestamptz NOT NULL,
  items jsonb NOT NULL,
  PRIMARY KEY (mode, observed_at)
);
CREATE TABLE IF NOT EXISTS discovery.tasks (
  mode text NOT NULL REFERENCES discovery.runs(mode),
  id text NOT NULL,
  value jsonb NOT NULL,
  lease uuid,
  lease_until timestamptz,
  lease_key text,
  manual_cn boolean NOT NULL DEFAULT false,
  hot_qualified_at timestamptz,
  PRIMARY KEY (mode, id)
);
ALTER TABLE discovery.tasks ADD COLUMN IF NOT EXISTS hot_qualified_at timestamptz;
CREATE INDEX IF NOT EXISTS discovery_hot_qualified ON discovery.tasks (mode, hot_qualified_at);

CREATE TABLE IF NOT EXISTS discovery.actions (
  task_id text NOT NULL,
  version integer NOT NULL,
  action_key text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (task_id, version)
);

CREATE TABLE IF NOT EXISTS discovery.mail_batches (
  key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('episode', 'hot', 'initial')),
  ready_at timestamptz NOT NULL,
  sealed_at timestamptz
);
CREATE TABLE IF NOT EXISTS discovery.mail_events (
  key text PRIMARY KEY,
  batch_key text NOT NULL REFERENCES discovery.mail_batches(key),
  task_id text NOT NULL
);
CREATE INDEX IF NOT EXISTS discovery_mail_events_batch ON discovery.mail_events(batch_key);
CREATE TABLE IF NOT EXISTS discovery.mail_deliveries (
  id uuid PRIMARY KEY,
  batch_key text NOT NULL REFERENCES discovery.mail_batches(key),
  recipient text NOT NULL,
  tasks jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'canceled', 'failed', 'unknown', 'bounced')),
  due_at timestamptz NOT NULL,
  lease uuid,
  lease_until timestamptz,
  failures integer NOT NULL DEFAULT 0,
  first_attempt_at timestamptz,
  payload jsonb,
  last_error text,
  provider_id text,
  UNIQUE (batch_key, recipient)
);
CREATE INDEX IF NOT EXISTS discovery_mail_due ON discovery.mail_deliveries(status, due_at);
COMMIT;
