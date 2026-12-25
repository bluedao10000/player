-- PostgreSQL 17. One transaction, safe to run on startup under concurrent deploys.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('folio-ops.growth.001'));
CREATE SCHEMA IF NOT EXISTS growth;

CREATE TABLE IF NOT EXISTS growth.pi_sessions (
  session_id text PRIMARY KEY,
  entries_jsonl text NOT NULL DEFAULT '',
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- @upgrade-v1
CREATE TABLE IF NOT EXISTS growth.packs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (btrim(title)<>''),
  work_slug text NOT NULL CHECK (work_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  work_title text NOT NULL CHECK (btrim(work_title) <> ''),
  visual_style text NOT NULL DEFAULT 'diagonal_split' CHECK (visual_style IN
    ('diagonal_split','micro_expression','contrast_comic','clue_board')),
  chapter_slug text NOT NULL CHECK (chapter_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  episode integer NOT NULL CHECK (episode > 0),
  character_slug text NOT NULL, character_name text NOT NULL,
  selected_provider text NOT NULL CHECK (selected_provider IN ('openai','gemini')),
  selected_model text NOT NULL CHECK (btrim(selected_model)<>''),
  hook_prompt text NOT NULL CHECK (length(btrim(hook_prompt)) BETWEEN 1 AND 600),
  pi_session_id text NOT NULL CHECK (btrim(pi_session_id)<>''),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','PUBLISHED','ARCHIVED')),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS packs_by_work ON growth.packs(work_slug,chapter_slug,created_at DESC);
CREATE INDEX IF NOT EXISTS packs_by_session ON growth.packs(pi_session_id,created_at DESC);
CREATE INDEX IF NOT EXISTS packs_by_queue ON growth.packs(status,created_at DESC);
CREATE INDEX IF NOT EXISTS packs_by_publication ON growth.packs(published_at DESC) WHERE published_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS growth.assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id uuid NOT NULL REFERENCES growth.packs(id) ON DELETE CASCADE,
  slot text NOT NULL CHECK (slot IN ('slide_1_meme','slide_2_chat','social_copy')),
  channel text NOT NULL CHECK (channel IN ('xiaohongshu','bilibili','community','tieba')),
  media_url text, copy_title text, copy_body text, prompt_used text,
  r2_key text GENERATED ALWAYS AS (
    CASE WHEN slot <> 'social_copy' THEN 'media/' || substring(media_url from 12) || '.png' END
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(pack_id,channel,slot),
  CHECK (CASE WHEN slot='social_copy' THEN copy_title IS NOT NULL AND copy_body IS NOT NULL
              ELSE media_url IS NOT NULL END)
);

CREATE TABLE IF NOT EXISTS growth.pack_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id uuid NOT NULL UNIQUE REFERENCES growth.packs(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('xiaohongshu','bilibili','community','tieba')),
  utm_campaign text NOT NULL, utm_content text NOT NULL UNIQUE CHECK (utm_content=pack_id::text),
  target_url text NOT NULL, external_post_url text,
  clicks integer NOT NULL DEFAULT 0,
  guest_turn1_users integer NOT NULL DEFAULT 0,
  guest_turn2_users integer NOT NULL DEFAULT 0,
  registered_users integer NOT NULL DEFAULT 0,
  synced_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (clicks >= guest_turn1_users AND guest_turn1_users >= guest_turn2_users
    AND guest_turn2_users >= registered_users AND registered_users >= 0)
);
CREATE INDEX IF NOT EXISTS links_by_campaign ON growth.pack_links(channel,utm_campaign);

COMMIT;
