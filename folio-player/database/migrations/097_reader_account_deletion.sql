ALTER TABLE reader_identities ADD COLUMN deleted_at timestamptz;
ALTER TABLE reader_identities ADD CONSTRAINT deleted_reader_has_no_login_identifiers
 CHECK (deleted_at IS NULL OR
        (email IS NULL AND google_sub IS NULL AND google_verified_email IS NULL AND import_choice IS NULL));

-- A shared row lock serializes in-flight personal-data writes with deletion.
-- Payment and credit ledgers keep their existing independent write rules.
CREATE FUNCTION require_active_reader() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
    owner_id uuid;
BEGIN
    IF TG_TABLE_NAME='reader_events' THEN
        owner_id := NEW.user_id;
    ELSE
        owner_id := NEW.reader_id;
    END IF;
    IF owner_id IS NOT NULL THEN
        PERFORM 1 FROM reader_identities
            WHERE id=owner_id AND deleted_at IS NULL FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'reader is no longer active' USING ERRCODE='23503';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION delete_reader_account(session_digest bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
    account reader_identities%ROWTYPE;
BEGIN
    SELECT i.* INTO account FROM reader_identities i
      WHERE i.deleted_at IS NULL AND i.id=(
        SELECT reader_id FROM reader_sessions WHERE digest=session_digest AND expires_at>now()
      ) FOR UPDATE;
    IF NOT FOUND OR NOT EXISTS (
        SELECT FROM reader_sessions
        WHERE digest=session_digest AND reader_id=account.id AND expires_at>clock_timestamp()
    ) THEN
        RETURN false;
    END IF;

    -- Keep only a de-identified account key for immutable billing history.
    UPDATE reader_identities
      SET email=NULL, google_sub=NULL, google_verified_email=NULL, import_choice=NULL,
          plan='free', plan_until=NULL, deleted_at=clock_timestamp()
      WHERE id=account.id;
    DELETE FROM reader_email_codes WHERE email=account.email;
    DELETE FROM google_email_continuations
      WHERE email=account.email OR google_sub=account.google_sub;
    DELETE FROM reader_sessions WHERE reader_id=account.id;
    DELETE FROM reader_wechat WHERE reader_id=account.id;
    DELETE FROM reader_wechat_union WHERE reader_id=account.id;
    DELETE FROM reader_apple WHERE reader_id=account.id;
    DELETE FROM wallet_challenges WHERE reader_id=account.id
      OR address IN (SELECT address FROM reader_wallets WHERE reader_id=account.id);
    DELETE FROM reader_wallets WHERE reader_id=account.id;
    DELETE FROM reader_wallet_events WHERE reader_id=account.id;
    DELETE FROM reader_bookmarks WHERE reader_id=account.id;
    DELETE FROM reader_positions WHERE reader_id=account.id;
    DELETE FROM exploration_sessions WHERE reader_id=account.id;
    DELETE FROM reader_ai_daily_turns WHERE reader_id=account.id;
    DELETE FROM reader_events WHERE user_id=account.id;
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION require_active_reader() FROM PUBLIC;
REVOKE ALL ON FUNCTION delete_reader_account(bytea) FROM PUBLIC;
DO $$
DECLARE
    rel text;
BEGIN
    EXECUTE format('ALTER FUNCTION require_active_reader() SET search_path TO %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION delete_reader_account(bytea) SET search_path TO %I, pg_temp', current_schema());
    FOREACH rel IN ARRAY ARRAY[
        'reader_sessions', 'reader_wechat', 'reader_wechat_union', 'reader_apple',
        'wallet_challenges', 'reader_wallets', 'reader_wallet_events', 'reader_bookmarks',
        'reader_positions', 'exploration_sessions', 'reader_ai_daily_turns'
    ]
    LOOP
        EXECUTE format(
            'CREATE TRIGGER require_active_reader BEFORE INSERT OR UPDATE ON %I
             FOR EACH ROW EXECUTE FUNCTION require_active_reader()', rel
        );
    END LOOP;
    CREATE TRIGGER require_active_reader BEFORE INSERT ON reader_events
      FOR EACH ROW EXECUTE FUNCTION require_active_reader();
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
        GRANT EXECUTE ON FUNCTION delete_reader_account(bytea) TO reader_app;
    END IF;
END
$$;
