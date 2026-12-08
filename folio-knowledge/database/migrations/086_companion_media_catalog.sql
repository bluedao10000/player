CREATE TABLE companion_media_catalog (
 work_version_id bigint NOT NULL REFERENCES world_releases(version_id),
 usage text NOT NULL CHECK (usage IN ('portrait','scene')),
 target_id text NOT NULL,
 asset_digest text NOT NULL CHECK (asset_digest ~ '^[0-9a-f]{64}$'),
 image text NOT NULL CHECK (image ~ '^/art/[a-zA-Z0-9_./~-]+$' AND image !~ '\.\.'),
 source_href text NOT NULL CHECK (btrim(source_href) <> ''),
 credit text NOT NULL CHECK (btrim(credit) <> ''),
 source_kind text NOT NULL CHECK (source_kind IN ('official_still','official_art','editorial','ai_guide')),
 display_basis text NOT NULL CHECK (btrim(display_basis) <> ''),
 reference_basis text CHECK (btrim(reference_basis) <> ''),
 earliest_chapter text NOT NULL DEFAULT '',
 earliest_scene text NOT NULL DEFAULT '',
 reveals boolean NOT NULL DEFAULT false,
 status text NOT NULL CHECK (status IN ('published','withdrawn')),
 slot integer REFERENCES media_candidates,
 round integer CHECK (round IN (1,2)),
 PRIMARY KEY (work_version_id,usage,target_id,asset_digest),
 CHECK ((slot IS NULL) = (round IS NULL)),
 CHECK (earliest_scene = '' OR earliest_chapter <> ''),
 CHECK (NOT reveals OR earliest_chapter <> ''),
 CHECK (
  (usage='portrait' AND target_id ~ '^[a-z0-9-]+$' AND source_kind <> 'official_still')
  OR (usage='scene' AND target_id ~ '^[a-z0-9-]+/[a-z0-9-]*/[a-zA-Z0-9_-]*$'
       AND target_id !~ '//$' AND earliest_chapter=split_part(target_id,'/',1)
       AND source_kind <> 'official_art')
 )
);

CREATE VIEW companion_published_media AS
 SELECT a.* FROM companion_media_catalog a
 JOIN published_worlds w ON w.version_id=a.work_version_id
 WHERE a.status='published'
 AND NOT EXISTS (SELECT FROM media_withdrawals x WHERE (x.slot,x.round)=(a.slot,a.round));

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT ON companion_published_media TO reader_app;
 END IF;
END $$;
