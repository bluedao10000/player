\set ON_ERROR_STOP on
UPDATE episode_plans p SET spec=jsonb_set(p.spec,'{publishToReader}','true')
FROM episode_production_requests r, scope_heads h, scope_acceptances a, visible_reader_scopes v
WHERE r.production_policy @> '{"publish_to_reader":true}' AND r.production_policy->>'queue'=COALESCE(NULLIF(current_setting('folio.aired_queue', true), ''), 'aired-episodes')
  AND r.world=p.world_slug AND r.first_episode=p.number AND r.last_episode=p.number
  AND h.topic=p.topic AND a.id=h.latest AND a.passed AND jsonb_array_length(a.checks)=5
  AND v.topic=p.topic AND v.id=a.id AND p.spec @> '{"publishToReader":false}'
RETURNING p.world_slug,p.number;

UPDATE episode_production_requests r SET stage='published',updated_at=now()
FROM episode_plans p JOIN scope_heads h USING(topic)
JOIN reader_release_attempts d ON d.topic=p.topic AND d.acceptance=h.latest
WHERE r.production_policy @> '{"publish_to_reader":true}' AND r.production_policy->>'queue'=COALESCE(NULLIF(current_setting('folio.aired_queue', true), ''), 'aired-episodes')
  AND r.stage IN ('executing','local_ready') AND r.reserved=0
  AND r.world=p.world_slug AND r.first_episode=p.number AND r.last_episode=p.number
  AND d.target_id IS NOT NULL AND d.finished_at IS NOT NULL AND d.error IS NULL;
