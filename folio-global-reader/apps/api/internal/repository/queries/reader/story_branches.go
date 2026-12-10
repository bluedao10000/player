package reader

import (
	resources "anime-agent/api/internal/repository/queries"
	_ "embed"
)

//go:embed story_branches.queries
var storyBranchesSQL string

var StoryBranches = resources.Statements(storyBranchesSQL)
