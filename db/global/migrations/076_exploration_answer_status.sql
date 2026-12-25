ALTER TABLE exploration_turns ADD COLUMN answer_status text
 CHECK (answer_status IS NULL OR (status='completed' AND answer_status IN ('full','limited','gap')));
