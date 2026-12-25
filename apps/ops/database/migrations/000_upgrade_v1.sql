-- One-time cleanup for pre-launch databases. Executed inside the v2 transaction.
-- Only the retired workflow records are discarded. Back up a shared database before upgrading.
DO $upgrade$
BEGIN
  IF to_regclass('growth.work_licenses') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE growth.packs ADD COLUMN work_title text;
  UPDATE growth.packs p SET work_title = w.work_title
    FROM growth.work_licenses w WHERE p.work_slug = w.work_slug;
  ALTER TABLE growth.packs
    ALTER COLUMN work_title SET NOT NULL,
    ADD CHECK (btrim(work_title) <> ''),
    ADD CHECK (work_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    ADD COLUMN visual_style text NOT NULL DEFAULT 'diagonal_split'
      CHECK (visual_style IN ('diagonal_split','micro_expression','contrast_comic','clue_board')),
    DROP CONSTRAINT packs_work_slug_fkey;

  ALTER TABLE growth.assets
    DROP COLUMN copyright_status, DROP COLUMN copyright_score, DROP COLUMN copyright_report,
    DROP COLUMN copyright_mock, DROP COLUMN scan_id, DROP COLUMN scan_started_at, DROP COLUMN checked_at,
    ADD COLUMN r2_key text GENERATED ALWAYS AS (
      CASE WHEN slot <> 'social_copy' THEN 'media/' || substring(media_url from 12) || '.png' END
    ) STORED;
  INSERT INTO growth.pi_sessions (session_id)
    SELECT DISTINCT pi_session_id FROM growth.packs ON CONFLICT DO NOTHING;

  DROP TABLE growth.approvals, growth.license_history, growth.work_licenses;
  DROP FUNCTION growth.record_license(), growth.archive_license();
END $upgrade$;
