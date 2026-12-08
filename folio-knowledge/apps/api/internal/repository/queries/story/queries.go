package story

import (
	_ "embed"

	resources "anime-agent/api/internal/repository/queries"
)

//go:embed assertions.queries
var source string

var SQL = resources.Statements(source)
