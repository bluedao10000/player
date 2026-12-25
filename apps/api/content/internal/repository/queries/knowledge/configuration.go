package knowledge

import (
	_ "embed"
	resources "folio.local/apps/api/content/internal/repository/queries"
)

//go:embed configuration.queries
var configurationSource string

var Configuration = resources.Statements(configurationSource)
