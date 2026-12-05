package exploration

import (
	_ "embed"

	resources "anime-agent/api/internal/repository/queries"
)

//go:embed knowledge.queries
var source string

var (
	statements      = resources.Statements(source)
	PreviousChapter = statements["PreviousChapter"]
	EpisodeChapter  = statements["EpisodeChapter"]
	ThroughChapter  = statements["ThroughChapter"]
	Perspective     = statements["Perspective"]
	StoryNames      = statements["StoryNames"]
	WorldSetting    = statements["WorldSetting"]
	Scope           = statements["Scope"]
	Knowledge       = statements["Knowledge"]
)
