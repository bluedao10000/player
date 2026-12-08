ALTER TABLE reader_positions
    ADD COLUMN title_lang text NOT NULL DEFAULT 'zh-CN',
    ADD COLUMN work_lang text NOT NULL DEFAULT 'zh-CN',
    ADD COLUMN excerpt_lang text NOT NULL DEFAULT 'zh-CN';
