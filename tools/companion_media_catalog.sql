BEGIN;

CREATE TEMP TABLE companion_media_audit ON COMMIT DROP AS
WITH worlds AS (
 SELECT slug,version_id,origin FROM published_worlds
), reader_art AS (
 SELECT w.version_id AS v,a.* FROM edition_reader_art a JOIN worlds w ON w.slug=a.world_slug
 WHERE a.kind IN ('character','scene')
), published_people AS (
 SELECT p.v,p.slug,p.card->>'href' href,p.card->>'portrait' image FROM published_characters p
 UNION
 SELECT p.v,p.slug,p.card->>'href',p.card->>'portrait' FROM extension_people p
), passed_portraits AS (
 SELECT DISTINCT ON (a.v,a.item_slug) a.v,'portrait' AS usage,a.item_slug AS target_id,a.source_sha256 digest,a.image,
  p.href AS source_href,a.credit,'ai_guide' AS source_kind,
  'Published edition portrait and accepted generation receipt' AS display_basis,
  null::text AS reference_basis,'' AS earliest_chapter,'' AS earliest_scene,false AS reveals,c.slot,c.round
 FROM reader_art a JOIN published_people p ON (p.v,p.slug,p.image)=(a.v,a.item_slug,a.image)
 JOIN media_candidates c ON c.stage='passed'
 LEFT JOIN episode_art_jobs j ON j.id=c.art_job
 JOIN media_steps g ON (g.slot,g.round,g.step)=(c.slot,c.round,'generate') AND g.error IS NULL
 WHERE a.kind='character' AND a.credit='AI 人物肖像'
 AND (coalesce(j.world_slug,CASE WHEN c.batch='bebop-portrait' THEN 'cowboy-bebop-tv' END),coalesce(j.slug,c.character_slug))=(a.world_slug,a.item_slug)
 AND g.result->>'sha'=a.source_sha256 AND a.image='/art/portraits/'||(g.result->>'public_sha')||'.webp'
 AND EXISTS (SELECT FROM media_steps r WHERE (r.slot,r.round)=(c.slot,c.round) AND r.error IS NULL
  AND r.step IN ('review','recheck') AND r.result->>'decision'='pass'
  AND r.result->'checks' @> '{"identity":true,"scene":true,"anatomy":true,"clean":true,"crop":true}')
 AND NOT EXISTS (SELECT FROM media_withdrawals x WHERE (x.slot,x.round)=(c.slot,c.round))
 ORDER BY a.v,a.item_slug,c.slot
), legacy_portraits AS (
 -- The published reader inventory registered these two exact square assets as
 -- character derivatives. Their inputs are the accepted generated scenes.
 SELECT a.v,'portrait',a.item_slug,a.source_sha256,a.image,p.href,a.credit,'ai_guide',
  'Published reader character derivative of the same accepted AI source',
  NULL,chapter,'',false,c.slot,c.round
 FROM (VALUES
  ('spike','asteroid-blues','/art/bebop/spike.webp'),
  ('ein','stray-dog-strut','/art/bebop/ein.webp')
 ) known(slug,chapter,image)
 JOIN reader_art a ON (a.world_slug,a.kind,a.item_slug,a.image)=('cowboy-bebop-tv','character',known.slug,known.image)
 JOIN published_people p ON (p.v,p.slug,p.image)=(a.v,a.item_slug,a.image)
 JOIN companion_published_members m ON (m.v,m.slug)=(a.v,known.chapter)
 JOIN visible_reader_scopes s ON (s.v,s.id)=(m.v,m.acceptance_id)
 CROSS JOIN LATERAL jsonb_array_elements(s.picks) pick
 JOIN media_candidates c ON (c.slot,c.round)=((pick->>'slot')::int,(pick->>'round')::int)
 WHERE a.credit='AI 场景插画' AND (pick->>'chapter',pick->>'sha')=(known.chapter,a.source_sha256)
), originals AS (
 SELECT p.v,'portrait',p.slug,r.digest,r.image,p.href,'Folio · 潮汐邮局','editorial',
  'Published original portrait in the editorial manifest and the public byte inventory',
  NULL,'','',false,NULL::integer,NULL::integer
 FROM jsonb_to_recordset(:'local_originals'::jsonb) AS r(slug text,image text,digest text)
 JOIN published_people p ON (p.slug,p.image)=(r.slug,r.image)
 JOIN worlds w ON w.version_id=p.v AND w.origin='original' AND w.slug='tidepost'
 JOIN world_evidence e ON (e.v,e.key,e.uri,e.locator)=(p.v,'editorial','local:worlddata/tidepost.json','manifest')
), all_picks AS (
 SELECT m.v,m.slug AS chapter,m.card->>'href' chapter_href,a.reader_copy->m.slug AS passages,p
 FROM companion_published_members m JOIN visible_reader_scopes a ON (a.v,a.id)=(m.v,m.acceptance_id)
 CROSS JOIN LATERAL jsonb_array_elements(a.picks) p WHERE p->>'chapter'=m.slug
), exact_picks AS (
 SELECT x.v,'scene',x.chapter||'//'||(x.p->>'block'),x.p->>'sha',x.p->>'image',
  x.chapter_href||'#reading-'||(x.p->>'block'),'AI 导读插画','ai_guide',
  'Published acceptance binds a generated slot and round to this exact reader paragraph',
  NULL,x.chapter,'',false,c.slot,c.round
 FROM all_picks x
 JOIN media_candidates c ON (c.slot,c.round)=((x.p->>'slot')::int,(x.p->>'round')::int) AND c.stage='passed'
 JOIN media_steps g ON (g.slot,g.round,g.step)=(c.slot,c.round,'generate') AND g.error IS NULL AND g.result->>'sha'=x.p->>'sha'
 WHERE (x.p->>'block') ~ '^[a-zA-Z0-9_-]+$' AND (x.p->>'sha') ~ '^[a-f0-9]{64}$'
 AND (x.p->>'image') ~ '^/art/[a-zA-Z0-9_./~-]+$'
 AND EXISTS (SELECT FROM jsonb_array_elements(x.passages) passage WHERE passage->>'key'=x.p->>'block')
), verified AS (
 SELECT * FROM passed_portraits
 UNION ALL SELECT * FROM legacy_portraits
 UNION ALL SELECT * FROM originals
 UNION ALL SELECT * FROM exact_picks
)
SELECT DISTINCT ON (v,usage,target_id,digest) *
FROM verified ORDER BY v,usage,target_id,digest,slot NULLS LAST;

\if :apply
INSERT INTO companion_media_catalog(work_version_id,usage,target_id,asset_digest,image,source_href,credit,source_kind,
 display_basis,reference_basis,earliest_chapter,earliest_scene,reveals,status,slot,round)
SELECT v,usage,target_id,digest,image,source_href,credit,source_kind,
 display_basis,reference_basis,earliest_chapter,earliest_scene,reveals,'published',slot,round FROM companion_media_audit
ON CONFLICT (work_version_id,usage,target_id,asset_digest) DO NOTHING;
\endif

WITH omissions AS (
 SELECT a.world_slug AS work,a.kind,a.item_slug AS target,
  CASE WHEN a.kind='scene' AND EXISTS (
   SELECT FROM edition_reader_art cover WHERE cover.world_slug=a.world_slug
   AND cover.kind IN ('work','chapter') AND cover.source_sha256=a.source_sha256
  ) THEN 'not_exact' ELSE 'rights_unverified' END AS reason
 FROM edition_reader_art a JOIN published_worlds w ON w.slug=a.world_slug
 WHERE a.kind IN ('character','scene') AND NOT EXISTS (
  SELECT FROM companion_media_audit v WHERE v.v=w.version_id AND v.digest=a.source_sha256 AND v.image=a.image
 )
)
SELECT jsonb_build_object('verified',coalesce((
 SELECT jsonb_agg(jsonb_build_object('version',v,'usage',usage,'target',target_id,'digest',digest,'kind',source_kind,
  'slot',slot,'round',round) ORDER BY v,usage,target_id,digest) FROM companion_media_audit),'[]'),
 'pending_review',coalesce((SELECT jsonb_agg(o ORDER BY work,kind,target) FROM omissions o),'[]'),
 'generation_calls',0);
COMMIT;
