-- Anonymous per-pack keys survive guest expiry. No account, prompt or IP data.
CREATE TABLE reader_pack_visits (
    pack uuid NOT NULL,
    visitor bytea NOT NULL,
    landed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (pack,visitor)
);

CREATE TABLE reader_pack_turns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pack uuid NOT NULL,
    visitor bytea NOT NULL,
    guest_id uuid NOT NULL,
    run_id uuid UNIQUE,
    completed boolean NOT NULL,
    claimed boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (pack,visitor) REFERENCES reader_pack_visits ON DELETE CASCADE
);
CREATE INDEX reader_pack_guest ON reader_pack_turns(guest_id);

-- Reduce each trial before deduplicating visitors. Two unrelated one-turn
-- sessions must never be treated as a completed trial.
CREATE VIEW reader_pack_funnel AS
WITH trials AS (
    SELECT pack,visitor,guest_id,count(*) FILTER (WHERE completed)>=2 AS finished,
           bool_or(claimed) AS claimed,max(updated_at) AS changed
    FROM reader_pack_turns GROUP BY pack,visitor,guest_id
)
SELECT v.pack,v.visitor,count(t.guest_id)>0 AS started,
       bool_or(t.finished) AS finished,bool_or(t.finished AND t.claimed) AS registered,
       greatest(v.landed_at,max(t.changed)) AS changed
FROM reader_pack_visits v LEFT JOIN trials t USING(pack,visitor)
GROUP BY v.pack,v.visitor;

-- Keep cumulative counts when the existing 90-day analytics job expires details.
CREATE TABLE reader_pack_totals (
    pack uuid PRIMARY KEY,
    clicks bigint NOT NULL,
    started bigint NOT NULL,
    finished bigint NOT NULL,
    registered bigint NOT NULL,
    changed timestamptz NOT NULL
);

-- Synchronous roleplay commits with its answer. Exploration completes later,
-- possibly after a claim moved the session to its new owner.
CREATE FUNCTION complete_pack_turn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE reader_pack_turns SET completed=true,updated_at=clock_timestamp()
    WHERE run_id=NEW.run_id AND NOT completed;
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pack attribution unavailable (%)', SQLSTATE;
    RETURN NEW;
END
$$;
CREATE TRIGGER complete_pack_turn AFTER UPDATE OF status ON exploration_turns
    FOR EACH ROW WHEN (NEW.status='completed' AND NEW.credit_period_start IS NULL)
    EXECUTE FUNCTION complete_pack_turn();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
        GRANT SELECT,INSERT,DELETE ON reader_pack_visits TO reader_app;
        GRANT SELECT,INSERT ON reader_pack_turns TO reader_app;
        GRANT SELECT ON reader_pack_funnel TO reader_app;
        GRANT SELECT,INSERT,UPDATE ON reader_pack_totals TO reader_app;
        GRANT UPDATE (completed,claimed,updated_at) ON reader_pack_turns TO reader_app;
    END IF;
END
$$;

-- Guest issuance purges expired activity. Publications covering all tables
-- require a replica identity for this DELETE even when no rows have expired.
ALTER TABLE reader_guest_activity REPLICA IDENTITY FULL;
