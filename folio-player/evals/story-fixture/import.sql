-- Test-only public read-model mirror. Never import synthetic media/production receipts.
DO $$
BEGIN
 IF current_schema() <> 'story_benchmark' OR EXISTS (SELECT FROM work_worlds) THEN
   RAISE EXCEPTION 'expected an empty story_benchmark schema';
 END IF;
END $$;
CREATE TEMP VIEW sample_worlds AS SELECT doc, doc->'overview'->'work' w,digest FROM samples;
INSERT INTO knowledge_sources(name,type,repository_url,data_url,check_url,asset_name)
SELECT 'benchmark-'||(w->>'slug'),'benchmark','public reader mirror','https://www.folio.example/api/v1/knowledge/worlds/'||(w->>'slug'),'test fixture','snapshot' FROM sample_worlds;
INSERT INTO knowledge_sync_runs(source_id,status)
SELECT id,'success' FROM knowledge_sources WHERE name LIKE 'benchmark-%';
INSERT INTO knowledge_source_versions(source_id,version,checksum,metadata,run_id)
SELECT s.id,f.digest,f.digest,'{}',r.id FROM sample_worlds f JOIN knowledge_sources s ON s.name='benchmark-'||(w->>'slug') JOIN knowledge_sync_runs r ON r.source_id=s.id;
CREATE TEMP VIEW worlds AS SELECT f.*,v.id v FROM sample_worlds f JOIN knowledge_sources s ON s.name='benchmark-'||(w->>'slug') JOIN knowledge_source_versions v ON v.source_id=s.id;
INSERT INTO works(id,canonical_title) SELECT (w->>'work_id')::uuid,w->>'title' FROM worlds;
INSERT INTO world_releases SELECT v,(w->>'work_id')::uuid FROM worlds;
INSERT INTO work_worlds(work_id,slug,version_id,name,edition,intro,cast_title,image,origin)
SELECT (w->>'work_id')::uuid,w->>'slug',v,w->>'title',w->>'edition_label',w->>'intro',w->>'cast_title',w->>'hero_asset_key',w->>'origin' FROM worlds;
INSERT INTO world_evidence SELECT v,'editorial',CASE WHEN w->>'origin'='original' THEN 'local:worlddata/tidepost.json' ELSE 'https://www.folio.example/api/v1/knowledge/worlds/'||(w->>'slug') END,CASE WHEN w->>'origin'='original' THEN 'manifest' ELSE 'public reader snapshot' END,digest FROM worlds;
INSERT INTO work_characters(v,slug,name,role,portrait,href,position,evidence)
SELECT v,p->>'slug',p->>'name',p->>'role',p->>'portrait',p->>'href',n,'editorial' FROM worlds CROSS JOIN LATERAL jsonb_array_elements(doc->'overview'->'characters') WITH ORDINALITY AS people(p,n);
CREATE TEMP VIEW chapters AS SELECT v,w->>'slug' work, c->'chapter' h,c,n::int position, c->'chapter'->>'slug' slug,(c->'chapter'->>'episode')::int ep,'benchmark-'||(w->>'slug')||'-'||(c->'chapter'->>'slug') topic FROM worlds CROSS JOIN LATERAL jsonb_array_elements(doc->'chapters') WITH ORDINALITY AS parts(c,n);
INSERT INTO work_chapters(v,slug,name,label,intro,href,position,episode,evidence)
SELECT v,slug,h->>'title',h->>'label',h->>'intro',h->>'href',position,ep,'editorial' FROM chapters WHERE ep IS NULL OR ep=1;
INSERT INTO chapter_blocks SELECT v,slug,b->>'key',b->>'text',n-1 FROM chapters CROSS JOIN LATERAL jsonb_array_elements(c->'blocks') WITH ORDINALITY AS blocks(b,n) WHERE ep IS NULL OR ep=1;
CREATE TEMP VIEW scene_data AS SELECT ch.*,s, b->>'key' block,b->>'text' body,n FROM chapters ch CROSS JOIN LATERAL jsonb_array_elements(c->'scenes') s CROSS JOIN LATERAL jsonb_array_elements(c->'blocks') WITH ORDINALITY AS blocks(b,n) WHERE b->'anchors' ? ('passage-'||(s->>'slug'));
INSERT INTO work_settings SELECT DISTINCT v,s->>'place' FROM scene_data;
INSERT INTO work_scenes(v,slug,chapter,name,place,text,block,position,evidence)
SELECT v,s->>'slug',slug,s->>'title',s->>'place',body,block,n,'editorial' FROM scene_data WHERE ep IS NULL OR ep=1;
INSERT INTO research_topics SELECT topic,work,ep,ep,true FROM chapters WHERE ep IS NOT NULL;
-- Episode extensions use the same release-chain join as a reader-received chapter.
-- The first episode and the short stories exercise the native publication path.
INSERT INTO episode_extensions(topic,slug,title,intro,place,scene_slug,scene_name,people)
SELECT topic,slug,h->>'title',h->>'intro',s->>'place',s->>'slug',s->>'title','[]'::jsonb
FROM scene_data WHERE ep>1;
-- Public citations carry per-sentence URL fragments. Give each distinct citation
-- its own document ID so the mirror cannot join a paragraph to a different URL.
CREATE TEMP VIEW paragraphs AS SELECT ch.*,p,i,k FROM chapters ch CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c->'research'->'paragraphs')='array' THEN c->'research'->'paragraphs' ELSE '[]'::jsonb END) WITH ORDINALITY AS pars(p,i) CROSS JOIN LATERAL (SELECT slug||'-'||i AS k) k0;
CREATE TEMP VIEW references_used AS SELECT topic,ep,i,k||'-'||j AS id,ref FROM paragraphs CROSS JOIN LATERAL jsonb_array_elements(p->'cites') WITH ORDINALITY AS refs(ref,j);
INSERT INTO research_runs(topic,v,attempt,stage,finished_at,documents,claims)
SELECT ch.topic,v,1,'ready',now(),(SELECT jsonb_agg(jsonb_build_object('id',id,'episode',ep,'url',rtrim(split_part(ref->>'url',':~:text=',1),'#'),'locator',ref->>'locator','quote',ref->>'quote') ORDER BY id) FROM references_used r WHERE r.topic=ch.topic),
(SELECT jsonb_agg(p||jsonb_build_object('episode',ep,'cites',(SELECT jsonb_agg(jsonb_build_object('id',r.id) ORDER BY r.id) FROM references_used r WHERE (r.topic,r.i)=(pr.topic,pr.i))) ORDER BY i) FROM paragraphs pr WHERE pr.topic=ch.topic)
FROM chapters ch WHERE ep IS NOT NULL;
INSERT INTO scope_acceptances(topic,v,rule,fingerprint,passed,checks,picks,edition_slug,scope_first,scope_last,research_run,reader_copy)
SELECT r.topic,r.v,1,'public-reader-mirror',true,'{}','[]',work,ep,ep,r.id,jsonb_build_object(slug,c->'reader_passages') FROM research_runs r JOIN chapters ch USING(topic,v);
INSERT INTO scope_heads SELECT topic,id,id FROM scope_acceptances WHERE fingerprint='public-reader-mirror';
