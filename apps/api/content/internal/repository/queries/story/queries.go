package story

import (
	_ "embed"

	resources "folio.local/apps/api/content/internal/repository/queries"
)

//go:embed assertions.queries
var source string

var SQL = resources.Statements(source)
