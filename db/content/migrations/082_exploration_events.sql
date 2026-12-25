CREATE TABLE exploration_turn_events (
    run_id uuid NOT NULL REFERENCES exploration_turns(run_id) ON DELETE CASCADE,
    seq bigint NOT NULL,
    event_type text NOT NULL CHECK (event_type IN ('stage','tool','checkpoint','media','done','interrupted','failed')),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (run_id, seq)
);

CREATE INDEX exploration_turn_events_created_at ON exploration_turn_events (created_at);
