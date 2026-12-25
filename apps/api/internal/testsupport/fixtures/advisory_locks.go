package fixtures

import (
	_ "embed"

	"folio.local/apps/api/internal/repository/queries"
)

//go:embed advisory_locks.queries
var lockSource string

var AdvisoryLocks = queries.Statements(lockSource)
