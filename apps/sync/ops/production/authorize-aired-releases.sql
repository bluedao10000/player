\set ON_ERROR_STOP on
UPDATE episode_plans p SET spec=jsonb_set(p.spec,'{publishToReader}','true')
FROM episode_production_requests r, scope_heads h, scope_acceptances a, visible_reader_scopes v
WHERE r.production_policy @> '{"publish_to_reader":true,"queue":"gz-20-aired-20261125"}'
  AND r.world=p.world_slug AND r.first_episode=p.number AND r.last_episode=p.number
  AND h.topic=p.topic AND a.id=h.latest AND a.passed AND jsonb_array_length(a.checks)=5
  AND v.topic=p.topic AND v.id=a.id AND p.spec @> '{"publishToReader":false}'
RETURNING p.world_slug,p.number;
