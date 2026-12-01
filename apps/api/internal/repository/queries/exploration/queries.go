package exploration

import (
	_ "embed"

	resources "anime-agent/api/internal/repository/queries"
)

//go:embed knowledge.queries
var source string

var (
	statements = resources.Statements(source)
	Scope      = statements["Scope"]
	Knowledge  = statements["Knowledge"]
)
