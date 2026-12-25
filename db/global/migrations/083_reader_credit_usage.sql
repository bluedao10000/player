ALTER TABLE exploration_turns ADD COLUMN credit_period_start timestamptz;
ALTER TABLE story_scene_jobs ADD COLUMN credit_period_start timestamptz,
    ADD COLUMN credit_operation_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE reader_credit_usage ADD COLUMN reason text NOT NULL DEFAULT 'exploration'
    CHECK (reason IN ('exploration', 'story_scene'));

CREATE INDEX exploration_pending_credit ON exploration_turns(reader_id, credit_period_start)
    WHERE status='running' AND credit_period_start IS NOT NULL;
CREATE INDEX story_pending_credit ON story_scene_jobs(branch_pk, credit_period_start)
    WHERE status IN ('queued', 'running') AND credit_period_start IS NOT NULL;

CREATE FUNCTION reader_credit_complete_exploration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO reader_credit_usage(reader_id, operation_id, period_start, microcredits, reason, recorded_at)
    VALUES (NEW.reader_id, NEW.run_id, NEW.credit_period_start, 1000000, 'exploration', clock_timestamp())
    ON CONFLICT (operation_id) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER reader_credit_complete_exploration AFTER UPDATE OF status ON exploration_turns
    FOR EACH ROW WHEN (OLD.status='running' AND NEW.status='completed'
        AND NEW.answer_status IN ('full', 'limited') AND NEW.credit_period_start IS NOT NULL)
    EXECUTE FUNCTION reader_credit_complete_exploration();

CREATE FUNCTION reader_credit_complete_scene() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO reader_credit_usage(reader_id, operation_id, period_start, microcredits, reason, recorded_at)
    SELECT b.reader_id, j.credit_operation_id, j.credit_period_start, 1000000, 'story_scene', clock_timestamp()
    FROM story_scene_jobs j JOIN story_branches b USING(branch_pk)
    WHERE j.branch_pk=NEW.branch_pk AND j.id=NEW.id AND j.credit_period_start IS NOT NULL
    ON CONFLICT (operation_id) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER reader_credit_complete_scene AFTER INSERT ON story_branch_turns
    FOR EACH ROW EXECUTE FUNCTION reader_credit_complete_scene();
