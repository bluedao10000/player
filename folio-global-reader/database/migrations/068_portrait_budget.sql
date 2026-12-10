CREATE OR REPLACE FUNCTION reserve_episode_subject(subject text,call_key uuid,step text,allowance bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE req uuid;
BEGIN
 -- An explicitly commissioned portrait belongs to one episode, including
 -- the first portrait produced before that episode can register its cast.
 IF split_part(subject,':',1)='media' THEN
   SELECT r.id INTO req FROM media_candidates c JOIN episode_art_jobs j ON j.id=c.art_job
   JOIN episode_production_requests r ON r.id::text=j.spec->>'budgetRequest' AND r.world=j.world_slug
   WHERE j.kind='portrait' AND c.slot::text=split_part(subject,':',2);
   IF req IS NOT NULL THEN
     IF reserve_episode_call(req,call_key,step,allowance) THEN RETURN req::text; END IF;
     RETURN 'paused';
   END IF;
 END IF;
 SELECT DISTINCT s.request_id INTO req FROM episode_request_specs s JOIN episode_plans p
 ON p.world_slug=s.world_slug AND p.number=s.number WHERE EXISTS(
 SELECT FROM research_runs r WHERE r.topic=p.topic AND 'research:'||r.id=subject)
 OR EXISTS(SELECT FROM media_candidates c JOIN episode_art_jobs j ON j.id=c.art_job
 WHERE j.world_slug=s.world_slug AND j.kind='scene' AND j.slug=p.spec->>'sceneSlug'
 AND split_part(subject,':',1)='media' AND split_part(subject,':',2)=c.slot::text);
 IF req IS NULL THEN RETURN 'unmanaged'; END IF;
 IF reserve_episode_call(req,call_key,step,allowance) THEN RETURN req::text; END IF;
 RETURN 'paused';
END $$;
