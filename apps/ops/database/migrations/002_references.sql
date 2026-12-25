BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('folio-ops.growth.002'));
ALTER TABLE growth.packs DROP CONSTRAINT IF EXISTS packs_visual_style_check,
  ALTER COLUMN visual_style SET DEFAULT 'original',
  ADD CONSTRAINT packs_visual_style_check CHECK (visual_style IN
    ('original','scene','free','diagonal_split','micro_expression','contrast_comic','clue_board'));

CREATE TABLE IF NOT EXISTS growth.visual_references (
  id uuid PRIMARY KEY,
  work_slug text NOT NULL,
  character_slug text NOT NULL,
  chapter_slug text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('frame','costume','standard')),
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reference_character ON growth.visual_references(work_slug,character_slug,created_at DESC);
CREATE TABLE IF NOT EXISTS growth.poster_bases (
  cover_id uuid PRIMARY KEY,
  base_id uuid NOT NULL,
  reference_ids uuid[] NOT NULL,
  layout text NOT NULL
);
COMMIT;
