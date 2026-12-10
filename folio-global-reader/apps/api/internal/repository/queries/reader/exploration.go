package reader

import (
	resources "anime-agent/api/internal/repository/queries"
	_ "embed"
)

//go:embed exploration.queries
var explorationSQL string
var Exploration = resources.Statements(explorationSQL)
