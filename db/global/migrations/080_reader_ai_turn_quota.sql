CREATE TABLE reader_ai_daily_turns (
 reader_id uuid NOT NULL REFERENCES reader_identities(id) ON DELETE CASCADE,
 quota_day date NOT NULL,
 used integer NOT NULL CHECK (used > 0),
 PRIMARY KEY(reader_id, quota_day)
);
