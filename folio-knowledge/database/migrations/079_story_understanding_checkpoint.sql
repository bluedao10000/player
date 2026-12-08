-- Existing private checkpoints predate understanding revisions and remain valid.
ALTER TABLE story_branches
  ADD CONSTRAINT story_initial_understanding_shape CHECK (
    NOT (initial_state ? 'understanding') OR initial_state @> '{"understanding":{"schemaVersion":1}}'
  ),
  ADD CONSTRAINT story_head_understanding_shape CHECK (
    NOT (state ? 'understanding') OR state @> '{"understanding":{"schemaVersion":1}}'
  );
ALTER TABLE story_branch_turns
  ADD CONSTRAINT story_turn_understanding_shape CHECK (
    NOT (state_after ? 'understanding') OR state_after @> '{"understanding":{"schemaVersion":1}}'
  );
