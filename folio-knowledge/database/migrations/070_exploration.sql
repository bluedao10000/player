CREATE TABLE exploration_sessions (
 reader_id uuid REFERENCES reader_identities ON DELETE CASCADE,
 work text NOT NULL, chapter text NOT NULL, scene text NOT NULL,
 PRIMARY KEY (reader_id,work)
);
CREATE TABLE exploration_turns (
 run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 reader_id uuid NOT NULL, work text NOT NULL, client_id uuid NOT NULL,
 version_id bigint NOT NULL, question text NOT NULL, chapter text NOT NULL, scene text NOT NULL,
 status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','completed','failed','interrupted')),
 answer text NOT NULL DEFAULT '', cards jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_until timestamptz, attempts integer NOT NULL DEFAULT 0,
 UNIQUE(reader_id,work,client_id),
 FOREIGN KEY(reader_id,work) REFERENCES exploration_sessions ON DELETE CASCADE
);
CREATE UNIQUE INDEX exploration_one_running ON exploration_turns(reader_id,work) WHERE status='running';
CREATE INDEX exploration_history ON exploration_turns(reader_id,work,created_at);
CREATE TABLE exploration_calls (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 run_id uuid NOT NULL REFERENCES exploration_turns ON DELETE CASCADE,
 tool text NOT NULL, query text NOT NULL, cards jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exploration_call_run ON exploration_calls(run_id);
