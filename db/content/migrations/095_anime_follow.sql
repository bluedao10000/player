CREATE TABLE anime_follow_source_status (
    source text NOT NULL,
    scope text NOT NULL,
    last_attempt_at timestamptz NOT NULL,
    last_success_at timestamptz,
    last_success_started_at timestamptz,
    error text,
    etag text,
    PRIMARY KEY (source, scope)
);

CREATE TABLE anime_follow_records (
    source text NOT NULL,
    scope text NOT NULL,
    record_key text NOT NULL,
    external_work_id text NOT NULL,
    work_id uuid REFERENCES works ON DELETE SET NULL,
    season_year int,
    season text CHECK (season IN ('WINTER', 'SPRING', 'SUMMER', 'FALL')),
    episode int CHECK (episode > 0),
    region text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('work', 'popularity', 'schedule', 'episode')),
    source_url text NOT NULL,
    fetched_at timestamptz NOT NULL,
    payload jsonb NOT NULL,
    PRIMARY KEY (source, scope, record_key),
    FOREIGN KEY (source, scope) REFERENCES anime_follow_source_status
);
CREATE INDEX anime_follow_records_work ON anime_follow_records(work_id, episode, kind);

CREATE TABLE anime_follow_changes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source text NOT NULL,
    scope text NOT NULL,
    record_key text NOT NULL,
    external_work_id text NOT NULL,
    work_id uuid REFERENCES works ON DELETE SET NULL,
    season_year int,
    season text,
    episode int,
    region text NOT NULL,
    kind text NOT NULL,
    source_url text NOT NULL,
    fetched_at timestamptz NOT NULL,
    previous jsonb,
    payload jsonb NOT NULL
);
CREATE INDEX anime_follow_changes_time ON anime_follow_changes(fetched_at, id);
CREATE INDEX anime_follow_changes_work ON anime_follow_changes(work_id, id);
