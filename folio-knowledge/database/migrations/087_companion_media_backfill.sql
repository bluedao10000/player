CREATE TABLE companion_media_targets (
 work_version_id bigint NOT NULL REFERENCES world_releases(version_id),
 usage text NOT NULL CHECK (usage IN ('portrait','scene')),
 target_id text NOT NULL,
 job_slug text NOT NULL CHECK (job_slug ~ '^[a-z0-9-]+$'),
 chapter text NOT NULL,
 scene text NOT NULL DEFAULT '',
 block text NOT NULL DEFAULT '',
 source_href text NOT NULL CHECK (source_href ~ '^/(work|story|character)/'),
 display_basis text NOT NULL CHECK (btrim(display_basis)<>''),
 reference_basis text,
 output_reference_basis text CHECK (btrim(output_reference_basis)<>''),
 refs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(refs)='array'),
 recipe_version text NOT NULL CHECK (recipe_version ~ '^[a-zA-Z0-9._-]+$'),
 spec jsonb NOT NULL CHECK (jsonb_typeof(spec)='object'),
 reserved_micros bigint NOT NULL CHECK (reserved_micros BETWEEN 1 AND 1000000000),
 required boolean NOT NULL DEFAULT true,
 reveals boolean NOT NULL DEFAULT false,
 registered_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (work_version_id,usage,target_id),
 CHECK (
  (usage='portrait' AND target_id=job_slug)
  OR (usage='scene' AND (scene<>'' OR block<>'') AND target_id=chapter||'/'||scene||'/'||block
      AND job_slug=CASE WHEN scene<>'' THEN scene ELSE chapter END)
 )
);

CREATE TABLE companion_media_gaps (
 work_version_id bigint NOT NULL,
 usage text NOT NULL,
 target_id text NOT NULL,
 observations bigint NOT NULL DEFAULT 1,
 last_seen timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (work_version_id,usage,target_id),
 FOREIGN KEY (work_version_id,usage,target_id) REFERENCES companion_media_targets ON DELETE CASCADE
);

CREATE TABLE companion_media_orders (
 work_version_id bigint NOT NULL,
 usage text NOT NULL,
 target_id text NOT NULL,
 ref_digest text NOT NULL CHECK (ref_digest ~ '^[a-f0-9]{64}$'),
 recipe_version text NOT NULL,
 art_job bigint NOT NULL REFERENCES episode_art_jobs(id),
 slot integer NOT NULL UNIQUE REFERENCES media_candidates,
 batch text NOT NULL,
 budget_day date NOT NULL,
 reserved_micros bigint NOT NULL CHECK (reserved_micros>0),
 spec jsonb NOT NULL CHECK (jsonb_typeof(spec)='object'),
 source_href text NOT NULL,
 display_basis text NOT NULL,
 reference_basis text,
 route text NOT NULL DEFAULT 'ark',
 model text NOT NULL,
 request_receipt jsonb,
 original_sha text CHECK (original_sha ~ '^[a-f0-9]{64}$'),
 public_sha text UNIQUE CHECK (public_sha ~ '^[a-f0-9]{64}$'),
 accepted_round integer CHECK (accepted_round IN (1,2)),
 published_at timestamptz,
 revoked_at timestamptz,
 PRIMARY KEY (work_version_id,usage,target_id,ref_digest,recipe_version),
 FOREIGN KEY (work_version_id,usage,target_id) REFERENCES companion_media_targets
);
CREATE INDEX companion_media_order_budget ON companion_media_orders(budget_day);
CREATE INDEX companion_media_order_batch ON companion_media_orders(batch);

CREATE TABLE companion_media_active (
 work_version_id bigint NOT NULL,
 usage text NOT NULL,
 target_id text NOT NULL,
 asset_digest text NOT NULL,
 PRIMARY KEY (work_version_id,usage,target_id),
 FOREIGN KEY (work_version_id,usage,target_id,asset_digest) REFERENCES companion_media_catalog
);

-- Keep audited bytes together with publication. Delivery serves these exact,
-- content-addressed renditions without an upstream re-encode.
CREATE TABLE companion_media_renditions (
 sha text PRIMARY KEY CHECK (sha ~ '^[a-f0-9]{64}$'),
 slot integer NOT NULL REFERENCES companion_media_orders(slot),
 kind text NOT NULL CHECK (kind IN ('phone','desktop','thumbnail')),
 width int NOT NULL CHECK (width BETWEEN 1 AND 2048),
 height int NOT NULL CHECK (height BETWEEN 1 AND 2048),
 body bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 1200000),
 metadata jsonb NOT NULL,
 UNIQUE(slot,kind)
);

CREATE TABLE companion_media_exposures (
 asset_id text NOT NULL REFERENCES companion_media_orders(public_sha),
 observed_day date NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now(),
 environment text NOT NULL CHECK (environment IN ('production','development','test')),
 PRIMARY KEY (asset_id,observed_day,environment)
);

CREATE OR REPLACE VIEW companion_published_media AS
 SELECT a.* FROM companion_media_catalog a JOIN published_worlds w ON w.version_id=a.work_version_id
 LEFT JOIN companion_media_active pick USING (work_version_id,usage,target_id)
 LEFT JOIN companion_media_orders job ON job.slot=a.slot
 WHERE a.status='published' AND (pick.asset_digest=a.asset_digest OR pick.asset_digest IS NULL AND job.slot IS NULL)
 AND NOT EXISTS (SELECT FROM media_withdrawals x WHERE (x.slot,x.round)=(a.slot,a.round));

CREATE VIEW companion_media_authorized_orders AS
 SELECT o.slot FROM companion_media_orders o JOIN published_worlds w ON w.version_id=o.work_version_id
 JOIN companion_media_targets t USING(work_version_id,usage,target_id)
 WHERE o.revoked_at IS NULL AND t.required AND t.display_basis=o.display_basis
 AND t.reference_basis IS NOT DISTINCT FROM o.reference_basis AND t.recipe_version=o.recipe_version
 AND t.output_reference_basis IS NOT DISTINCT FROM (o.spec->>'outputReferenceBasis')
 AND t.refs=o.spec->'referenceSelection'
 AND NOT EXISTS (
  SELECT FROM jsonb_array_elements(o.spec->'references') ref
  WHERE NOT EXISTS (SELECT FROM companion_published_media a WHERE a.work_version_id=o.work_version_id
   AND a.asset_digest=ref->>'asset_id' AND a.reference_basis IS NOT NULL)
 );

-- SSE and ordinary history share the same filtering even for old durable events.
CREATE VIEW companion_media_revoked AS
 SELECT work_version_id,usage,target_id,public_sha FROM companion_media_orders WHERE revoked_at IS NOT NULL;

CREATE FUNCTION companion_visible_art(art jsonb) RETURNS jsonb
 LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN job.public_sha IS NULL THEN art
             WHEN replacement.asset_digest IS NOT NULL THEN jsonb_build_object(
                'assetId',replacement.asset_digest,'image',replacement.image,'sourceKind',replacement.source_kind,'credit',replacement.credit)
        END
 FROM (SELECT 1) seed LEFT JOIN companion_media_revoked job ON (art->>'assetId')=job.public_sha
 LEFT JOIN LATERAL (
  SELECT a.* FROM companion_published_media a
  WHERE (a.work_version_id,a.usage,a.target_id)=(job.work_version_id,job.usage,job.target_id)
  ORDER BY a.asset_digest LIMIT 1
 ) replacement ON job.public_sha IS NOT NULL
$$;

CREATE FUNCTION companion_visible_person(person jsonb) RETURNS jsonb
 LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN art IS NOT NULL THEN jsonb_set(person,'{art}',art) END
 FROM companion_visible_art(person->'art') AS rendered(art)
$$;

CREATE FUNCTION companion_visible_media(media jsonb) RETURNS jsonb
 LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN jsonb_typeof(media)='array' THEN coalesce((
  SELECT jsonb_agg(card ORDER BY n) FROM (
   SELECT n,CASE item->>'kind'
    WHEN 'scene' THEN CASE WHEN art IS NULL THEN item-'art' ELSE jsonb_set(item,'{art}',art) END
    WHEN 'person' THEN CASE WHEN person IS NOT NULL THEN jsonb_set(item,'{person}',person) END
    WHEN 'relation' THEN CASE WHEN jsonb_array_length(people)=2 THEN jsonb_set(item,'{people}',people) END
    ELSE item END AS card
   FROM jsonb_array_elements(media) WITH ORDINALITY AS c(item,n)
   LEFT JOIN LATERAL companion_visible_art(item->'art') AS scene_art(art) ON item->>'kind'='scene'
   LEFT JOIN LATERAL companion_visible_person(item->'person') AS portrait(person) ON item->>'kind'='person'
   LEFT JOIN LATERAL (
    SELECT jsonb_agg(p ORDER BY ord) FILTER (WHERE p IS NOT NULL) AS people
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(item->'people')='array' THEN item->'people' ELSE '[]'::jsonb END) WITH ORDINALITY AS members(member,ord)
    CROSS JOIN LATERAL companion_visible_person(member) AS portrait(p)
   ) pair ON item->>'kind'='relation'
  ) AS filtered WHERE card IS NOT NULL),'[]'::jsonb) ELSE media END
$$;

CREATE VIEW companion_media_delivery AS
 SELECT r.sha,r.kind,r.slot,r.body,r.width,r.height,r.metadata
 FROM companion_media_renditions r JOIN companion_media_orders o USING (slot)
 JOIN companion_media_catalog a ON a.slot=o.slot AND a.asset_digest=o.public_sha AND a.status='published'
 JOIN published_worlds w ON w.version_id=o.work_version_id
 WHERE o.published_at IS NOT NULL AND o.revoked_at IS NULL;

CREATE VIEW companion_media_exposable AS
 SELECT o.public_sha,o.published_at,o.revoked_at FROM companion_media_orders o
 JOIN companion_published_media a ON a.slot=o.slot AND a.asset_digest=o.public_sha
 WHERE o.published_at IS NOT NULL AND o.revoked_at IS NULL;

DO $$
DECLARE role_name text;
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT ON companion_media_delivery,companion_media_exposable,companion_media_revoked TO reader_app;
  GRANT INSERT ON companion_media_exposures TO reader_app;
  GRANT SELECT, INSERT, UPDATE ON companion_media_gaps TO reader_app;
  GRANT SELECT ON companion_media_targets TO reader_app;
 END IF;
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('sync_app','folio_media') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON companion_media_targets,companion_media_gaps,companion_media_orders,companion_media_active,companion_media_catalog,companion_media_renditions TO %I',role_name);
  EXECUTE format('GRANT DELETE ON companion_media_active TO %I',role_name);
  EXECUTE format('GRANT SELECT ON companion_media_exposures,companion_published_media,companion_media_authorized_orders TO %I',role_name);
  EXECUTE format('GRANT USAGE ON SEQUENCE episode_candidate_slots TO %I',role_name);
 END LOOP;
END $$;
