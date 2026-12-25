-- Adding the column before the default leaves pre-migration reader turns unpinned.
ALTER TABLE exploration_turns ADD COLUMN story_snapshot pg_snapshot;
ALTER TABLE exploration_turns ALTER COLUMN story_snapshot SET DEFAULT pg_current_snapshot();
ALTER TABLE exploration_calls ADD COLUMN perspective text NOT NULL DEFAULT '',
 ADD COLUMN story_at integer;

CREATE TABLE story_assertions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 version_id bigint NOT NULL REFERENCES world_releases,
 stable_key text NOT NULL CHECK (length(trim(stable_key)) > 0),
 domain text NOT NULL CHECK (domain IN ('work','character','relationship','world','event','narrative','timeline','style','media')),
 subject text NOT NULL, predicate text NOT NULL, object_key text NOT NULL,
 body text NOT NULL CHECK (length(trim(body)) > 0 AND length(body)<=1200),
 assertion_type text NOT NULL CHECK (assertion_type IN ('fact','interpretation','hypothesis','reader_theory','generated_content')),
 confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
 story_from integer, story_to integer, narrative_order integer, release_order integer,
 CHECK (story_to >= story_from),
 provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance)='object'),
 fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
 supersedes bigint,
 UNIQUE(version_id,stable_key,id),
 FOREIGN KEY(version_id,stable_key,supersedes) REFERENCES story_assertions(version_id,stable_key,id),
 UNIQUE(version_id,stable_key,fingerprint),
 proposed_by text NOT NULL CHECK (length(trim(proposed_by)) > 0),
 proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 verified_by text, review_reason text, verified_at timestamptz,
 published_by text, published_at timestamptz, published_xid xid8,
 rejected_by text, rejected_at timestamptz, rejection_reason text,
 CHECK (num_nonnulls(rejected_by,rejected_at,rejection_reason) IN (0,3)),
 CHECK (rejected_by IS NULL OR (published_xid IS NULL AND length(trim(rejected_by))>0 AND length(trim(rejection_reason))>0)),
 CHECK (num_nonnulls(verified_by,review_reason,verified_at) IN (0,3)),
 CHECK (verified_by IS NULL OR
    (verified_by<>proposed_by AND length(trim(verified_by))>0 AND length(trim(review_reason))>0
     AND assertion_type IN ('fact','interpretation'))),
 CHECK (num_nonnulls(published_by,published_at,published_xid) IN (0,3)),
 CHECK (published_by IS NULL OR (verified_at IS NOT NULL AND length(trim(published_by))>0))
);
-- A publication can have at most one published successor, including the first edition.
CREATE UNIQUE INDEX story_one_successor ON story_assertions(version_id,stable_key,supersedes) NULLS NOT DISTINCT
 WHERE published_xid IS NOT NULL;
CREATE INDEX story_current ON story_assertions(version_id,domain,stable_key,id DESC) WHERE published_xid IS NOT NULL;
CREATE UNIQUE INDEX story_single_candidate ON story_assertions(version_id,stable_key)
 WHERE published_xid IS NULL AND rejected_by IS NULL;

CREATE TABLE story_citations (
 assertion_id bigint NOT NULL REFERENCES story_assertions,
 role text NOT NULL CHECK (role IN ('evidence','reveal','awareness')),
 person text NOT NULL DEFAULT '',
 ordinal integer NOT NULL CHECK (ordinal >= 0),
 chapter text NOT NULL CHECK (length(trim(chapter))>0),
 passage_key text NOT NULL CHECK (passage_key ~ '^evidence/.+'),
 digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
 known_story_from integer CHECK (known_story_from IS NULL OR role='awareness'),
 PRIMARY KEY(assertion_id,role,person,ordinal),
 UNIQUE(assertion_id,role,person,chapter,passage_key),
 CHECK ((role='awareness')=(person<>'') AND (role='evidence' OR ordinal=0) AND ordinal<8)
);

CREATE TABLE story_assertion_links (
 version_id bigint NOT NULL, source_key text NOT NULL, assertion_id bigint NOT NULL,
 target_key text NOT NULL, target_id bigint NOT NULL,
 kind text NOT NULL CHECK(kind IN ('cause','effect','setup','payoff','trigger')),
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 7),
 citation_role text GENERATED ALWAYS AS ('evidence'::text) STORED,
 citation_person text GENERATED ALWAYS AS (''::text) STORED,
 evidence_ordinal integer NOT NULL,
 PRIMARY KEY(assertion_id,ordinal), UNIQUE(assertion_id,kind,target_key),
 CHECK(source_key<>target_key),
 FOREIGN KEY(version_id,source_key,assertion_id) REFERENCES story_assertions(version_id,stable_key,id),
 FOREIGN KEY(version_id,target_key,target_id) REFERENCES story_assertions(version_id,stable_key,id),
 FOREIGN KEY(assertion_id,citation_role,citation_person,evidence_ordinal) REFERENCES story_citations(assertion_id,role,person,ordinal)
);
CREATE INDEX story_links_target ON story_assertion_links(version_id,target_key,target_id);

CREATE OR REPLACE VIEW story_revision_details AS
SELECT a.*,w.slug AS work,
 jsonb_build_object(
  'id',a.id,'version',a.version_id,'work',w.slug,'key',a.stable_key,'domain',a.domain,
  'subject',a.subject,'predicate',a.predicate,'object',a.object_key,'text',a.body,
  'assertionType',a.assertion_type,'confidence',a.confidence,'storyFrom',a.story_from,
  'storyTo',a.story_to,'narrativeOrder',a.narrative_order,'releaseOrder',a.release_order,
  'provenance',a.provenance,'supersedes',coalesce(a.supersedes,0),
  'evidence',r.evidence,'reveal',r.reveal,'awareness',r.awareness,
  'awarenessStoryFrom',r.knows_from,'links',r.links) AS payload
FROM story_assertions a JOIN world_releases v ON v.version_id=a.version_id
JOIN work_worlds w ON w.work_id=v.work_id
CROSS JOIN LATERAL (
 WITH refs AS (
  SELECT c.role,c.person,c.ordinal,c.known_story_from,
   jsonb_build_object('chapter',c.chapter,'key',c.passage_key,'digest',c.digest) AS ref
  FROM story_citations c WHERE c.assertion_id=a.id
 )
 SELECT (SELECT jsonb_agg(ref ORDER BY ordinal) FROM refs WHERE role='evidence') AS evidence,
  (SELECT ref FROM refs WHERE role='reveal') AS reveal,
  (SELECT jsonb_object_agg(person,ref) FROM refs WHERE role='awareness') AS awareness,
  (SELECT jsonb_object_agg(person,known_story_from) FROM refs WHERE known_story_from IS NOT NULL) AS knows_from,
  (SELECT jsonb_agg(jsonb_build_object('kind',l.kind,'key',l.target_key,'id',l.target_id,'evidence',r.ref) ORDER BY l.ordinal)
   FROM story_assertion_links l JOIN refs r ON r.role='evidence' AND r.ordinal=l.evidence_ordinal
   WHERE l.assertion_id=a.id) AS links
) r;
