-- Run as database owner on folio before enabling Ops snapshot publication.
BEGIN;
GRANT SELECT ON home_world_slots, published_characters, extension_people,
  published_scenes, published_extensions, published_chapters, edition_opening_scenes,
  companion_episode_packs, companion_pack_sets, chapter_research, edition_reader_intros,
  chapter_appearances, scene_appearances, visible_reader_scopes, work_storylines,
  chapter_blocks, work_chapters, work_storyline_chapters, extension_cast,
  edition_reader_chapters, world_evidence, work_scenes TO folio_knowledge_ops;
GRANT SELECT(world,chapter,task,patch) ON editor_heads TO folio_knowledge_ops;
GRANT SELECT(id,status,published_at) ON editor_tasks TO folio_knowledge_ops;
GRANT SELECT(id,documents,claims) ON research_runs TO folio_knowledge_ops;
GRANT SELECT(id,topic,spec) ON episode_plans TO folio_knowledge_ops;
COMMIT;
