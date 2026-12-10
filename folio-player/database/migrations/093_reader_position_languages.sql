ALTER TABLE reader_positions
    ADD COLUMN title_lang text NOT NULL DEFAULT 'zh-CN',
    ADD COLUMN work_lang text NOT NULL DEFAULT 'zh-CN',
    ADD COLUMN excerpt_lang text NOT NULL DEFAULT 'zh-CN';

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT (title_lang, work_lang, excerpt_lang), INSERT (title_lang, work_lang, excerpt_lang), UPDATE (title_lang, work_lang, excerpt_lang) ON TABLE reader_positions TO reader_app;
 END IF;
END $$;
