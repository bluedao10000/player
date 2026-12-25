CREATE TABLE knowledge_editorial_works (
    work text PRIMARY KEY,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    legacy_work_id uuid UNIQUE REFERENCES works(id),
    external_work_id text NOT NULL UNIQUE,
    source text NOT NULL CHECK (source IN ('bangumi','bangumi-data')),
    title text NOT NULL CHECK (btrim(title) <> ''),
    source_url text NOT NULL,
    source_fetched_at timestamptz NOT NULL
);

ALTER TABLE knowledge_episode_revisions
    ADD COLUMN reading jsonb CHECK (reading IS NULL OR (jsonb_typeof(reading)='object' AND publication IS NOT NULL)),
    ALTER CONSTRAINT knowledge_episode_revisions_work_fkey DEFERRABLE INITIALLY DEFERRED;
