package reader

import _ "embed"
import resources "anime-agent/api/internal/repository/queries"

//go:embed growth.queries
var growthSource string

var growthQueries = resources.Statements(growthSource)
var RecordEvent = growthQueries["RecordEvent"]
var ExpireEvents = growthQueries["ExpireEvents"]
