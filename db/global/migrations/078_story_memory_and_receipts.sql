ALTER TABLE story_branch_turns ADD COLUMN memory_request jsonb
 CHECK(memory_request IS NULL OR jsonb_typeof(memory_request)='object');
ALTER TABLE story_scene_jobs ADD COLUMN diagnostic jsonb
 CHECK(diagnostic IS NULL OR (status='failed' AND jsonb_typeof(diagnostic)='object'));
