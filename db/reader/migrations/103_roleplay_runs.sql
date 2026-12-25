-- A committed reservation outlives the short admission transaction. No prompt,
-- reply or model secret is copied out of the reader's existing session.
CREATE TABLE reader_roleplay_runs (
    run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reader_id uuid NOT NULL,
    work text NOT NULL,
    chapter text NOT NULL,
    session_id uuid NOT NULL,
    request_id uuid NOT NULL,
    request_hash bytea NOT NULL CHECK (octet_length(request_hash)=32),
    status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed','expired')),
    credit_period_start timestamptz,
    quota_day date,
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '45 seconds',
    CHECK (credit_period_start IS NOT NULL OR quota_day IS NULL),
    FOREIGN KEY (reader_id,work,chapter,session_id)
        REFERENCES reader_roleplay_sessions(reader_id,work,chapter,id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX roleplay_running_session ON reader_roleplay_runs(reader_id,work,chapter,session_id)
    WHERE status='running';
-- A confirmed failure can be retried explicitly. An expired dispatch has an
-- unknown upstream outcome and must not be sent again under the same ID.
CREATE UNIQUE INDEX roleplay_request ON reader_roleplay_runs(reader_id,work,chapter,session_id,request_id)
    WHERE status<>'failed';
CREATE INDEX roleplay_run_expiry ON reader_roleplay_runs(expires_at) WHERE status='running';

-- Keep the existing guest budget after successful turns and account upgrades.
-- Roll back only the reservation matching a failed, orphaned or expired run.
CREATE FUNCTION release_guest_roleplay_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    IF OLD.status='running' AND OLD.credit_period_start IS NULL
       AND (TG_OP='DELETE' OR NEW.status IN ('failed','expired')) THEN
        DELETE FROM reader_guest_activity WHERE guest_id=OLD.reader_id AND run_id=OLD.run_id;
    END IF;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION release_guest_roleplay_reservation() FROM PUBLIC;
CREATE TRIGGER release_guest_roleplay_reservation AFTER DELETE OR UPDATE OF status ON reader_roleplay_runs
    FOR EACH ROW EXECUTE FUNCTION release_guest_roleplay_reservation();
DO $$
BEGIN
    EXECUTE format('ALTER FUNCTION release_guest_roleplay_reservation() SET search_path TO %I, pg_temp', current_schema());
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
        GRANT SELECT, INSERT (reader_id,work,chapter,session_id,request_id,request_hash,credit_period_start,quota_day),
              UPDATE (status) ON reader_roleplay_runs TO reader_app;
        GRANT SELECT, INSERT, UPDATE (used) ON reader_ai_daily_turns TO reader_app;
    END IF;
END
$$;
