package fixtures

import _ "embed"
import resources "anime-agent/api/internal/repository/queries"

//go:embed growth.queries
var growthSource string

var GrowthCounts = resources.Statements(growthSource)["GrowthCounts"]

var SeedGrowthPurchases = resources.Statements(growthSource)["SeedGrowthPurchases"]
var GrowthPurchaseTotals = resources.Statements(growthSource)["GrowthPurchaseTotals"]
