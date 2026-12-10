-- Reader-owned creative state. Existing exploration rows remain valid and unchanged.
CREATE TABLE story_branches (
 branch_pk bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 id uuid NOT NULL,
 reader_id uuid NOT NULL, work text NOT NULL, session_id uuid NOT NULL,
 version_id bigint NOT NULL REFERENCES world_releases,
 parent_id uuid, parent_revision bigint CHECK (parent_revision>=0),
 revision bigint NOT NULL DEFAULT 0 CHECK (revision>=0),
 initial_state jsonb NOT NULL, state jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(reader_id,work,session_id,id),
 UNIQUE(reader_id,work,session_id,version_id,id),
 FOREIGN KEY(reader_id,work,session_id) REFERENCES exploration_sessions ON DELETE CASCADE,
 FOREIGN KEY(reader_id,work,session_id,version_id,parent_id)
   REFERENCES story_branches(reader_id,work,session_id,version_id,id) ON DELETE CASCADE,
 CHECK ((parent_id IS NULL)=(parent_revision IS NULL) AND id IS DISTINCT FROM parent_id),
 CHECK (jsonb_typeof(initial_state)='object' AND jsonb_typeof(state)='object')
);
CREATE TABLE story_branch_turns (
 branch_pk bigint NOT NULL REFERENCES story_branches ON DELETE CASCADE,
 id uuid NOT NULL, revision bigint NOT NULL CHECK (revision>0),
 source_run uuid NOT NULL REFERENCES exploration_turns ON DELETE CASCADE,
 question text NOT NULL, scene text NOT NULL,
 finalization jsonb NOT NULL CHECK (jsonb_typeof(finalization)='object'),
 state_after jsonb NOT NULL CHECK (jsonb_typeof(state_after)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(branch_pk,revision), UNIQUE(branch_pk,id)
);

CREATE TABLE story_scene_jobs (
 branch_pk bigint NOT NULL REFERENCES story_branches ON DELETE CASCADE,
 id uuid NOT NULL, expected_revision bigint NOT NULL CHECK(expected_revision>=0),
 question text NOT NULL, source_turn_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed')),
 lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, failures integer NOT NULL DEFAULT 0,
 error_code text CHECK (error_code IN ('conflict','invalid','unavailable')),
 PRIMARY KEY(branch_pk,id)
);
CREATE UNIQUE INDEX story_one_pending_scene ON story_scene_jobs(branch_pk)
 WHERE status IN ('queued','running');
CREATE INDEX story_pending_lease ON story_scene_jobs(lease_until) WHERE status IN ('queued','running');
