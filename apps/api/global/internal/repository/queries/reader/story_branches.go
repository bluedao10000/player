package reader

import (
	_ "embed"
	resources "folio.local/apps/api/global/internal/repository/queries"
)

//go:embed story_branches.queries
var storyBranchesSQL string

var StoryBranches = resources.Statements(storyBranchesSQL)
