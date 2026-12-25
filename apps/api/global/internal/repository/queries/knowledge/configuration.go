package knowledge

import (
	_ "embed"
	resources "folio.local/apps/api/global/internal/repository/queries"
)

//go:embed configuration.queries
var configurationSource string

var Configuration = resources.Statements(configurationSource)
