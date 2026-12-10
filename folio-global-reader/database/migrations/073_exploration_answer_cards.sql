ALTER TABLE exploration_turns ADD COLUMN artifact jsonb;
ALTER TABLE exploration_calls ADD COLUMN status text NOT NULL DEFAULT 'completed'
 CHECK (status IN ('searching','completed','failed'));
CREATE UNIQUE INDEX exploration_search_snapshot ON exploration_calls(run_id,query) WHERE tool='search_web';
