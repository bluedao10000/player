CREATE TABLE companion_pack_sets (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 v bigint NOT NULL REFERENCES world_releases(version_id),
 digest text NOT NULL CHECK (length(digest)=64),
 schema_version int NOT NULL CHECK (schema_version=1),
 manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest)='object'),
 base jsonb NOT NULL CHECK (jsonb_typeof(base)='object' AND
   coalesce(jsonb_array_length(base->'topics') BETWEEN 3 AND 5,false)),
 active boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (v,digest)
);
CREATE UNIQUE INDEX companion_pack_sets_active ON companion_pack_sets(v) WHERE active;

CREATE TABLE companion_episode_packs (
 set_id bigint NOT NULL REFERENCES companion_pack_sets(id) ON DELETE CASCADE,
 chapter text NOT NULL,
 episode int,
 position int NOT NULL,
 summary text NOT NULL CHECK (btrim(summary)<>''),
 entities text[] NOT NULL,
 search_tags text[] NOT NULL,
 body jsonb NOT NULL CHECK (jsonb_typeof(body)='object' AND
   coalesce(jsonb_array_length(body->'topics') BETWEEN 3 AND 5,false)),
 PRIMARY KEY (set_id,chapter)
);
CREATE INDEX companion_episode_packs_position ON companion_episode_packs(set_id,position);

ALTER TABLE exploration_sessions ADD COLUMN context_kind text CHECK (context_kind IN ('work','chapter','scene'));
ALTER TABLE exploration_turns
 ADD COLUMN pack_set_id bigint REFERENCES companion_pack_sets(id),
 ADD COLUMN context_kind text CHECK (context_kind IN ('work','chapter','scene'));
CREATE INDEX exploration_turn_pack ON exploration_turns(pack_set_id) WHERE pack_set_id IS NOT NULL;

-- The catalogue's native card wins when an extension repeats its slug.
CREATE VIEW companion_published_members AS
SELECT c.v,c.slug,c.episode,c.position,c.name AS title,c.card,NULL::text AS topic,a.id AS acceptance_id
FROM published_chapters c JOIN published_worlds w ON w.version_id=c.v
LEFT JOIN LATERAL (
 SELECT s.id FROM visible_reader_scopes s WHERE s.v=c.v AND s.world_slug=w.slug
 AND c.episode BETWEEN s.first_episode AND s.last_episode ORDER BY s.id DESC LIMIT 1
) a ON true
UNION ALL
(SELECT DISTINCT ON (e.v,e.slug) e.v,e.slug,e.first_episode,e.first_episode,e.title,e.chapter,e.topic,e.id
FROM published_extensions e
WHERE NOT EXISTS (SELECT FROM published_chapters c WHERE (c.v,c.slug)=(e.v,e.slug))
ORDER BY e.v,e.slug,e.id DESC);

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT ON companion_pack_sets, companion_episode_packs, companion_published_members TO reader_app;
  GRANT SELECT (context_kind), INSERT (context_kind), UPDATE (context_kind) ON exploration_sessions TO reader_app;
  GRANT SELECT (pack_set_id,context_kind), INSERT (pack_set_id,context_kind) ON exploration_turns TO reader_app;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='sync_app') THEN
  GRANT SELECT, INSERT ON companion_pack_sets, companion_episode_packs TO sync_app;
  GRANT UPDATE (active) ON companion_pack_sets TO sync_app;
  GRANT SELECT ON companion_published_members TO sync_app;
  GRANT USAGE ON SEQUENCE companion_pack_sets_id_seq TO sync_app;
 END IF;
END $$;

CREATE FUNCTION companion_topic_projection(payload jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT coalesce(jsonb_build_object('companion_topics',
  (SELECT jsonb_agg(topic->>'question' ORDER BY n)
   FROM jsonb_array_elements(payload->'topics') WITH ORDINALITY t(topic,n)
   WHERE nullif(topic->>'question','') IS NOT NULL)), '{}'::jsonb)
 WHERE payload IS NOT NULL
$$;
