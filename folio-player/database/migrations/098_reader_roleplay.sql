CREATE TABLE reader_episode_watches (
    reader_id uuid REFERENCES reader_identities ON DELETE CASCADE,
    work text NOT NULL,
    chapter text NOT NULL,
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (reader_id,work,chapter)
);

CREATE TABLE reader_roleplay_sessions (
    reader_id uuid NOT NULL,
    work text NOT NULL,
    chapter text NOT NULL,
    id uuid NOT NULL,
    scene text NOT NULL,
    publication_revision bigint NOT NULL CHECK (publication_revision>0),
    state jsonb NOT NULL DEFAULT '{"mode":"acting","turns":[]}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (reader_id,work,chapter,id),
    FOREIGN KEY (reader_id,work,chapter) REFERENCES reader_episode_watches ON DELETE CASCADE
);

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
        GRANT SELECT,INSERT ON reader_episode_watches,reader_roleplay_sessions TO reader_app;
        GRANT UPDATE (state,updated_at) ON reader_roleplay_sessions TO reader_app;
        GRANT INSERT (reader_id,operation_id,period_start,microcredits,reason) ON reader_credit_usage TO reader_app;
    END IF;
END
$$;

CREATE TRIGGER require_active_reader BEFORE INSERT OR UPDATE ON reader_episode_watches
FOR EACH ROW EXECUTE FUNCTION require_active_reader();
CREATE TRIGGER require_active_reader BEFORE INSERT OR UPDATE ON reader_roleplay_sessions
FOR EACH ROW EXECUTE FUNCTION require_active_reader();

CREATE FUNCTION purge_reader_roleplay() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    DELETE FROM reader_episode_watches WHERE reader_id=NEW.id;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION purge_reader_roleplay() FROM PUBLIC;
DO $$
BEGIN
    EXECUTE format('ALTER FUNCTION purge_reader_roleplay() SET search_path TO %I, pg_temp', current_schema());
END
$$;

CREATE TRIGGER purge_reader_roleplay AFTER UPDATE OF deleted_at ON reader_identities
    FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION purge_reader_roleplay();
