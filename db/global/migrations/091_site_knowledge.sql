CREATE TABLE site_knowledge_heads (
 work text PRIMARY KEY,
 source_work_id uuid,
 market text NOT NULL CHECK (market='global'),
 revision bigint NOT NULL CHECK (revision>0),
 digest text NOT NULL,
 pages jsonb NOT NULL CHECK (jsonb_typeof(pages)='object')
);

ALTER VIEW companion_published_members RENAME TO legacy_companion_published_members;
CREATE VIEW companion_published_members AS
 SELECT m.* FROM legacy_companion_published_members m
 WHERE NOT EXISTS (SELECT FROM work_worlds w JOIN site_knowledge_heads h ON h.work=w.slug WHERE w.version_id=m.v)
 UNION ALL
 SELECT w.version_id,m.slug,m.episode,m.position,m.title,m.card,NULL::text,NULL::bigint
 FROM published_worlds w JOIN site_knowledge_heads h ON h.work=w.slug
 CROSS JOIN LATERAL jsonb_to_recordset(h.pages->'members') AS m(slug text,episode int,position int,title text,card jsonb);
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT ON site_knowledge_heads,companion_published_members TO reader_app;
 END IF;
END $$;

CREATE TABLE site_knowledge_assets (
 digest text PRIMARY KEY, mime text NOT NULL, body bytea NOT NULL
);
CREATE TABLE site_knowledge_asset_refs (
 work text REFERENCES site_knowledge_heads(work), digest text REFERENCES site_knowledge_assets(digest),
 PRIMARY KEY (work,digest)
);
CREATE INDEX site_knowledge_refs_by_digest ON site_knowledge_asset_refs(digest);
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT ON site_knowledge_assets,site_knowledge_asset_refs TO reader_app;
 END IF;
END $$;

CREATE TABLE site_translated_pages (
 work text NOT NULL REFERENCES site_knowledge_heads(work),
 page_key text NOT NULL,
 locale text NOT NULL,
 source_page jsonb NOT NULL,
 translated_page jsonb NOT NULL,
 PRIMARY KEY (work,page_key,locale)
);
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
  GRANT SELECT ON site_translated_pages TO reader_app;
 END IF;
END $$;
