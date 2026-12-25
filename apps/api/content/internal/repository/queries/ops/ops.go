package ops

import (
	_ "embed"

	resources "folio.local/apps/api/content/internal/repository/queries"
)

//go:embed ops.queries
var opsSource string

var opsQueries = resources.Statements(opsSource)
var SeedOpsMediaBatchWorlds = opsQueries["SeedOpsMediaBatchWorlds"]
