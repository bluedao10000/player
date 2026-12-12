CREATE TABLE reader_work_follows (
    reader_id uuid NOT NULL REFERENCES reader_identities ON DELETE CASCADE,
    work text NOT NULL CHECK (work ~ '^[a-z0-9][a-z0-9_-]{0,159}$'),
    PRIMARY KEY (reader_id,work)
);

CREATE TABLE reader_episode_guesses (
    reader_id uuid NOT NULL,
    work text NOT NULL,
    chapter text NOT NULL,
    publication_revision bigint NOT NULL CHECK (publication_revision > 0),
    prediction_index integer NOT NULL CHECK (prediction_index >= 0),
    note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (reader_id,work,chapter,publication_revision),
    FOREIGN KEY (reader_id,work,chapter) REFERENCES reader_episode_watches ON DELETE CASCADE
);

CREATE TABLE reader_episode_guess_locks (
    reader_id uuid NOT NULL REFERENCES reader_identities ON DELETE CASCADE,
    work text NOT NULL,
    chapter text NOT NULL,
    PRIMARY KEY (reader_id,work,chapter)
);

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
        GRANT SELECT,INSERT,DELETE ON reader_work_follows TO reader_app;
        GRANT SELECT,INSERT ON reader_episode_guesses TO reader_app;
        GRANT UPDATE (prediction_index,note,updated_at) ON reader_episode_guesses TO reader_app;
        GRANT SELECT,INSERT ON reader_episode_guess_locks TO reader_app;
    END IF;
END
$$;

CREATE TRIGGER require_active_reader BEFORE INSERT OR UPDATE ON reader_work_follows
FOR EACH ROW EXECUTE FUNCTION require_active_reader();
CREATE TRIGGER require_active_reader BEFORE INSERT OR UPDATE ON reader_episode_guesses
FOR EACH ROW EXECUTE FUNCTION require_active_reader();
CREATE TRIGGER require_active_reader BEFORE INSERT ON reader_episode_guess_locks
FOR EACH ROW EXECUTE FUNCTION require_active_reader();

CREATE OR REPLACE FUNCTION purge_reader_roleplay() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    DELETE FROM reader_work_follows WHERE reader_id=NEW.id;
    DELETE FROM reader_episode_guess_locks WHERE reader_id=NEW.id;
    DELETE FROM reader_episode_watches WHERE reader_id=NEW.id;
    RETURN NEW;
END
$$;
DO $$
BEGIN
    EXECUTE format('ALTER FUNCTION purge_reader_roleplay() SET search_path TO %I, pg_temp', current_schema());
END
$$;
