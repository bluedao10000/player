package reader

import (
	_ "embed"
	resources "folio.local/apps/api/global/internal/repository/queries"
)

//go:embed exploration.queries
var explorationSQL string
var Exploration = resources.Statements(explorationSQL)
