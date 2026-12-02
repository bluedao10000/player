package fixtures

import _ "embed"
import resources "anime-agent/api/internal/repository/queries"

//go:embed world.queries
var worldSource string

var (
	worldSourceQueries          = resources.Statements(worldSource)
	WithdrawExploreWorld        = worldSourceQueries["WithdrawExploreWorld"]
	ExploreTurnReadAnchor       = worldSourceQueries["ExploreTurnReadAnchor"]
	CreateExploreIsolationWorld = worldSourceQueries["CreateExploreIsolationWorld"]
	RemoveIsolationChapter      = worldSourceQueries["RemoveIsolationChapter"]
	WorldRevision               = worldSourceQueries["WorldRevision"]
	InsertPreface               = worldSourceQueries["InsertPreface"]
	InsertSecondScene           = worldSourceQueries["InsertSecondScene"]
	InsertUnsupportedAppearance = worldSourceQueries["InsertUnsupportedAppearance"]
	CreateBebopWork             = worldSourceQueries["CreateBebopWork"]
	AttachBebopSource           = worldSourceQueries["AttachBebopSource"]
	SetBebopURLs                = worldSourceQueries["SetBebopURLs"]
	SetSupplementURL            = worldSourceQueries["SetSupplementURL"]
	PublishedCast               = worldSourceQueries["PublishedCast"]
	ArtCompleteness             = worldSourceQueries["ArtCompleteness"]
	OpsWorldMappingCount        = worldSourceQueries["OpsWorldMappingCount"]
	TidepostOpsMappingCount     = worldSourceQueries["TidepostOpsMappingCount"]
	ForceWorldReimport          = worldSourceQueries["ForceWorldReimport"]
)

var RegisterTestOpening = worldSourceQueries["RegisterTestOpening"]
