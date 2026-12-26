-- Roleplay now reserves a run before dispatch, just like exploration.
CREATE TRIGGER complete_pack_turn AFTER UPDATE OF status ON reader_roleplay_runs
    FOR EACH ROW WHEN (NEW.status='completed' AND NEW.credit_period_start IS NULL)
    EXECUTE FUNCTION complete_pack_turn();

ALTER TABLE reader_pack_totals
    ADD COLUMN third bigint NOT NULL DEFAULT 0,
    ADD COLUMN claimed bigint NOT NULL DEFAULT 0;
UPDATE reader_pack_totals SET claimed=registered;

-- A visitor may have several expired guest sessions. Never add their turns together.
CREATE OR REPLACE VIEW reader_pack_funnel AS
WITH trials AS (
    SELECT pack,visitor,guest_id,count(*) FILTER (WHERE completed) AS answers,
           bool_or(claimed) AS claimed,max(updated_at) AS changed
    FROM reader_pack_turns GROUP BY pack,visitor,guest_id
)
SELECT v.pack,v.visitor,coalesce(bool_or(t.answers>=1),false) AS started,
       bool_or(t.answers>=2) AS finished,bool_or(t.answers>=2 AND t.claimed) AS registered,
       greatest(v.landed_at,max(t.changed)) AS changed,
       bool_or(t.answers>=3) AS third,bool_or(t.answers>=1 AND t.claimed) AS claimed
FROM reader_pack_visits v LEFT JOIN trials t USING(pack,visitor)
GROUP BY v.pack,v.visitor;
