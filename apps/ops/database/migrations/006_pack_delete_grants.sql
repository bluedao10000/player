BEGIN;
SELECT pg_advisory_xact_lock(hashtext('folio-ops.growth.006'));
DO $$BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='folio_ops_runtime') THEN
  GRANT DELETE ON growth.packs, growth.assets, growth.pack_links, growth.poster_bases, batch.returns TO folio_ops_runtime;
  GRANT SELECT ON growth.poster_bases, growth.visual_references, discovery.lookbook TO folio_ops_runtime;
  GRANT UPDATE (source_id) ON batch.jobs TO folio_ops_runtime;
 END IF;
END$$;
COMMIT;
