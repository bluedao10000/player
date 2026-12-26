-- Derived, replaceable cache for public character topics and roleplay scene openers.
-- Keyed by content_digest + policy_version so profile edits, scene revisions, or withdrawals
-- immediately invalidate stale candidates without republishing chapters or mutating sessions.
CREATE TABLE chat_suggestions (
    market text NOT NULL DEFAULT 'cn',
    locale text NOT NULL DEFAULT 'zh-CN',
    kind text NOT NULL CHECK (kind IN ('character_topics', 'scene_openers')),
    work text NOT NULL,
    target_key text NOT NULL,
    content_digest text NOT NULL,
    policy_version text NOT NULL,
    suggestions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(suggestions) = 'array'),
    pinned jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(pinned) = 'array'),
    disabled boolean NOT NULL DEFAULT false,
    missing_reason text NOT NULL DEFAULT '',
    model text NOT NULL DEFAULT '',
    meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (market, locale, kind, work, target_key, content_digest, policy_version)
);

CREATE INDEX chat_suggestions_active_idx
    ON chat_suggestions (market, locale, kind, work, target_key, policy_version)
    WHERE NOT disabled;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'reader_app') THEN
        GRANT SELECT ON chat_suggestions TO reader_app;
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sync_app') THEN
        GRANT SELECT, INSERT, UPDATE ON chat_suggestions TO sync_app;
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'editor_app') THEN
        GRANT SELECT, INSERT, UPDATE ON chat_suggestions TO editor_app;
    END IF;
END
$$;
