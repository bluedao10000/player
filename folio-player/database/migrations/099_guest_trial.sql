ALTER TABLE reader_identities
    ADD COLUMN is_guest boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT guest_has_no_login_identifiers CHECK (NOT is_guest OR
        (email IS NULL AND google_sub IS NULL AND google_verified_email IS NULL AND import_choice IS NULL));

CREATE TABLE reader_guest_sessions (
    digest bytea PRIMARY KEY,
    reader_id uuid NOT NULL REFERENCES reader_identities(id) ON DELETE CASCADE,
    ip_hash bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX reader_guest_expiry ON reader_guest_sessions(expires_at);

-- One service salt shared by replicas, including across restarts.
CREATE TABLE reader_guest_salt (salt uuid PRIMARY KEY DEFAULT gen_random_uuid());
INSERT INTO reader_guest_salt DEFAULT VALUES;

-- Keep rate limits after claim. NULL slot records issuance. A turn with no
-- exploration run is a synchronous roleplay turn and rolls back on failure.
CREATE TABLE reader_guest_activity (
    guest_id uuid NOT NULL,
    ip_hash bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    quota_day date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Shanghai')::date,
    slot integer,
    run_id uuid UNIQUE,
    UNIQUE (quota_day,slot)
);
CREATE INDEX guest_activity_ip ON reader_guest_activity(ip_hash,created_at);
CREATE INDEX guest_activity_reader ON reader_guest_activity(guest_id) WHERE slot IS NOT NULL;

CREATE FUNCTION release_failed_guest_turn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    DELETE FROM reader_guest_activity WHERE run_id=NEW.run_id;
    RETURN NEW;
END
$$;
CREATE TRIGGER release_failed_guest_turn AFTER UPDATE OF status ON exploration_turns
    FOR EACH ROW WHEN (NEW.status='failed' AND NEW.credit_period_start IS NULL)
    EXECUTE FUNCTION release_failed_guest_turn();

CREATE FUNCTION purge_expired_guests() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    DELETE FROM reader_identities i USING reader_guest_sessions s
      WHERE i.id=s.reader_id AND i.is_guest AND s.expires_at<=now();
    DELETE FROM reader_guest_activity WHERE created_at<now()-interval '8 days';
END
$$;

ALTER TABLE exploration_turns
    DROP CONSTRAINT exploration_turns_reader_id_work_session_id_fkey,
    ADD FOREIGN KEY (reader_id,work,session_id) REFERENCES exploration_sessions
        ON UPDATE CASCADE ON DELETE CASCADE;

CREATE FUNCTION claim_guest_trial(guest_session_digest bytea, target_reader_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    guest_id uuid;
BEGIN
    PERFORM 1 FROM reader_identities
      WHERE id=target_reader_id AND NOT is_guest AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT i.id INTO guest_id FROM reader_guest_sessions s JOIN reader_identities i ON i.id=s.reader_id
      WHERE s.digest=guest_session_digest AND i.is_guest AND i.deleted_at IS NULL
        AND s.expires_at>now() FOR UPDATE OF i,s;
    IF NOT FOUND OR NOT EXISTS (SELECT FROM reader_guest_sessions
        WHERE digest=guest_session_digest AND expires_at>clock_timestamp()) THEN
        RETURN false;
    END IF;

    INSERT INTO reader_episode_watches(reader_id,work,chapter,confirmed_at)
      SELECT target_reader_id,work,chapter,confirmed_at FROM reader_episode_watches
      WHERE reader_id=guest_id ON CONFLICT DO NOTHING;
    INSERT INTO reader_roleplay_sessions(reader_id,work,chapter,id,scene,publication_revision,state,created_at,updated_at)
      SELECT target_reader_id,work,chapter,id,scene,publication_revision,state,created_at,updated_at
      FROM reader_roleplay_sessions WHERE reader_id=guest_id ON CONFLICT DO NOTHING;

    UPDATE exploration_sessions g SET is_initial=false
      WHERE g.reader_id=guest_id AND g.is_initial AND EXISTS (
        SELECT FROM exploration_sessions t WHERE t.reader_id=target_reader_id AND t.work=g.work AND t.is_initial
      );
    UPDATE exploration_sessions SET reader_id=target_reader_id WHERE reader_id=guest_id;
    DELETE FROM reader_identities WHERE id=guest_id;
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION claim_guest_trial(bytea,uuid), purge_expired_guests(), release_failed_guest_turn() FROM PUBLIC;
DO $$
BEGIN
    EXECUTE format('ALTER FUNCTION claim_guest_trial(bytea,uuid) SET search_path TO %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION purge_expired_guests() SET search_path TO %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION release_failed_guest_turn() SET search_path TO %I, pg_temp', current_schema());
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
        GRANT SELECT (is_guest,deleted_at), INSERT (is_guest) ON reader_identities TO reader_app;
        GRANT SELECT ON reader_guest_salt TO reader_app;
        GRANT SELECT,INSERT ON reader_guest_sessions,reader_guest_activity TO reader_app;
        GRANT EXECUTE ON FUNCTION claim_guest_trial(bytea,uuid),purge_expired_guests() TO reader_app;
    END IF;
END
$$;
