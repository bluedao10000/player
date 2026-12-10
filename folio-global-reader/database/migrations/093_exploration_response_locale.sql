ALTER TABLE exploration_turns
    ADD COLUMN response_locale text NOT NULL DEFAULT 'zh-CN'
    CHECK (response_locale IN ('en', 'zh-CN', 'ja', 'ko'));

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT (response_locale), INSERT (response_locale) ON TABLE exploration_turns TO reader_app;
  -- Installations upgrading from 092 already have these position columns.
  GRANT SELECT (title_lang,work_lang,excerpt_lang), INSERT (title_lang,work_lang,excerpt_lang),
   UPDATE (title_lang,work_lang,excerpt_lang) ON TABLE reader_positions TO reader_app;
 END IF;
END $$;
