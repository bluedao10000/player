BEGIN;
SELECT pg_advisory_xact_lock(hashtext('folio-ops.companion.008'));
CREATE SCHEMA IF NOT EXISTS companion;

CREATE TABLE IF NOT EXISTS companion.pack_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_key text NOT NULL,
  work_id text NOT NULL,
  character_id text NOT NULL,
  display_name text NOT NULL,
  asset_version text NOT NULL,
  pack_sha256 text NOT NULL UNIQUE,
  atlas_sha256 text NOT NULL,
  fallback_sha256 text NOT NULL,
  atlas_bytes integer NOT NULL CHECK (atlas_bytes > 0),
  fallback_bytes integer NOT NULL CHECK (fallback_bytes > 0),
  frame_count integer NOT NULL CHECK (frame_count > 0),
  config jsonb NOT NULL,
  atlas jsonb NOT NULL,
  qc_report jsonb,
  status text NOT NULL DEFAULT 'staged'
    CHECK (status IN ('staged', 'approved', 'published', 'rejected', 'archived')),
  cdn_prefix text NOT NULL,
  pack_url text NOT NULL,
  atlas_url text NOT NULL,
  fallback_url text NOT NULL,
  created_by text NOT NULL DEFAULT 'operator',
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by text,
  reviewed_at timestamptz,
  review_note text,
  published_by text,
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS companion_pack_versions_key_created
  ON companion.pack_versions (asset_key, created_at DESC);

CREATE TABLE IF NOT EXISTS companion.release_pointers (
  asset_key text PRIMARY KEY,
  active_version_id uuid REFERENCES companion.pack_versions(id) ON DELETE RESTRICT,
  previous_version_id uuid REFERENCES companion.pack_versions(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'operator',
  last_reason text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS companion.manifest_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  global_enabled boolean NOT NULL DEFAULT false,
  manifest_version bigint NOT NULL DEFAULT 0,
  manifest_sha256 text,
  manifest_url text NOT NULL DEFAULT '/published/v1/companions/manifest.json',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'system'
);

INSERT INTO companion.manifest_state (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS companion.release_audit (
  id bigserial PRIMARY KEY,
  asset_key text,
  version_id uuid REFERENCES companion.pack_versions(id) ON DELETE RESTRICT,
  action text NOT NULL
    CHECK (action IN ('stage', 'approve', 'reject', 'publish', 'disable', 'rollback', 'toggle_global')),
  actor text NOT NULL,
  reason text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS companion_release_audit_created
  ON companion.release_audit (created_at DESC, id DESC);

DO $$BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='folio_ops_runtime') THEN
    GRANT USAGE ON SCHEMA companion TO folio_ops_runtime;
    GRANT SELECT, INSERT, UPDATE ON companion.pack_versions TO folio_ops_runtime;
    GRANT SELECT, INSERT, UPDATE ON companion.release_pointers TO folio_ops_runtime;
    GRANT SELECT, INSERT, UPDATE ON companion.manifest_state TO folio_ops_runtime;
    GRANT SELECT, INSERT ON companion.release_audit TO folio_ops_runtime;
    GRANT USAGE, SELECT ON SEQUENCE companion.release_audit_id_seq TO folio_ops_runtime;
  END IF;
END$$;
COMMIT;
