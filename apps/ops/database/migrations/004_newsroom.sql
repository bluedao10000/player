BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('folio-ops.newsroom.004'));
CREATE TABLE IF NOT EXISTS discovery.editions (
  work text NOT NULL, chapter text NOT NULL, episode integer NOT NULL, source jsonb NOT NULL,
  pilot boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1,
  stage text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  next_run timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
  copy jsonb, art jsonb, quality jsonb, issue text, live jsonb,
  PRIMARY KEY (work,chapter)
);
CREATE TABLE IF NOT EXISTS discovery.edition_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work text NOT NULL, chapter text NOT NULL,
  created timestamptz NOT NULL DEFAULT now(), action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS edition_history ON discovery.edition_log(created);
CREATE TABLE IF NOT EXISTS discovery.editorial_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK(id), rollout boolean NOT NULL DEFAULT false,
  daily_images integer NOT NULL DEFAULT 36, daily_calls integer NOT NULL DEFAULT 240,
  paused boolean NOT NULL DEFAULT false
);
INSERT INTO discovery.editorial_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS discovery.interactions (
  day date NOT NULL, work text NOT NULL, chapter text NOT NULL, version integer NOT NULL,
  event text NOT NULL, total integer NOT NULL DEFAULT 0,
  PRIMARY KEY(day,work,chapter,version,event)
);
-- One inspected reference per work and source image. Keep old looks for auditing.
CREATE TABLE IF NOT EXISTS discovery.lookbook (
 work text NOT NULL, digest text NOT NULL, object_id uuid NOT NULL, description text NOT NULL,
 created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(work,digest)
);
COMMIT;
