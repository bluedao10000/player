ALTER TABLE exploration_sessions
 ADD COLUMN session_id uuid NOT NULL DEFAULT gen_random_uuid(),
 ADD COLUMN last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ADD COLUMN is_initial boolean NOT NULL DEFAULT true;

ALTER TABLE exploration_turns ADD COLUMN session_id uuid;
UPDATE exploration_turns t SET session_id=s.session_id
FROM exploration_sessions s WHERE (t.reader_id,t.work)=(s.reader_id,s.work);

ALTER TABLE exploration_turns
 ALTER COLUMN session_id SET NOT NULL,
 DROP CONSTRAINT exploration_turns_reader_id_work_fkey,
 DROP CONSTRAINT exploration_turns_reader_id_work_client_id_key;
ALTER TABLE exploration_sessions
 DROP CONSTRAINT exploration_sessions_pkey,
 ADD PRIMARY KEY (reader_id,work,session_id),
 ALTER COLUMN is_initial SET DEFAULT false;

ALTER TABLE exploration_turns
 ADD FOREIGN KEY (reader_id,work,session_id) REFERENCES exploration_sessions ON DELETE CASCADE,
 ADD UNIQUE (reader_id,work,session_id,client_id);

DROP INDEX exploration_one_running;
DROP INDEX exploration_history;
CREATE UNIQUE INDEX exploration_initial_session ON exploration_sessions(reader_id,work) WHERE is_initial;
CREATE INDEX exploration_recent_sessions ON exploration_sessions(reader_id,work,last_used_at DESC,session_id);
CREATE UNIQUE INDEX exploration_one_running ON exploration_turns(reader_id,work,session_id) WHERE status='running';
CREATE INDEX exploration_history ON exploration_turns(reader_id,work,session_id,created_at,run_id);
