package metering

import _ "embed"
import resources "folio.local/apps/api/content/internal/repository/queries"

//go:embed ledger.queries
var ledgerSource string

var (
	ledgerSourceQueries = resources.Statements(ledgerSource)
	SaveModelCall       = ledgerSourceQueries["SaveModelCall"]
	MatchExistingCall   = ledgerSourceQueries["MatchExistingCall"]
)
